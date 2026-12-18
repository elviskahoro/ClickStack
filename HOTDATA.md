# Running ClickStack on Hotdata

A connection with `backend: "hotdata"` runs ClickStack's ClickHouse SQL on a
[Hotdata](https://hotdata.dev) instant database through its `clickhouse` dialect
transpiler. Unset `backend` means ClickHouse, as before.

| Connection field     | Meaning for Hotdata                                             |
| -------------------- | --------------------------------------------------------------- |
| `backend`            | `hotdata`                                                       |
| `host`               | Hotdata API URL (`https://api.hotdata.dev/v1`)                  |
| `password`           | Hotdata API key (stored server-side, never sent to the browser) |
| `username`           | unused                                                          |
| `hotdataWorkspaceId` | workspace id                                                    |
| `hotdataDatabaseId`  | instant database id queries run inside                          |

Create one with `POST /api/connections` using those fields. Sources then point
at tables in that database (schema `default` is what the OTel schemas use).

How it works:

- Server code (API, alerts, MCP) builds clients with `createClickhouseClient`
  (`packages/api/src/clickhouse.ts`), which returns a `HotdataClient`
  (`packages/common-utils/src/clickhouse/hotdata.ts`).
- The browser posts to `/api/hotdata-proxy` with the connection id; the API runs
  the query so the key stays server-side.
- `DESCRIBE` and `system.tables` are answered from `information_schema`, including when
  identifier params arrive quoted (`"system"."tables"`). The onboarding checklist's
  `sum(total_rows)` is answered by counting the source tables; `EXPLAIN ESTIMATE` returns an empty
  success, since ClickStack only checks that it runs.
- Hotdata returns column names and no types, and names unaliased expressions its own way. The client
  renames columns from the SELECT text (like ClickHouse) and, for columns with no values, types
  them from the SELECT list (aggregates are numeric, `__hdx_time_bucket` and `Timestamp` are
  DateTime). Without that, charts over an empty window throw and the results table shows raw
  strings.
- The results table reads `JSONCompactEachRowWithNamesAndTypes` as a names row, a types row, then
  one array per row; `HotdataResultSet.stream()` emits that shape.
- Queries tied to a connection wait for the connection list (`ensureHotdataConnectionIds`) so the
  browser never sends a Hotdata query to the ClickHouse proxy (404).
- Known upstream gaps and the interim rewrites (`hotdataRewrites.ts`) are
  tracked as issues in this repo, each mirroring a `hotdata-dev/hotdata-cli`
  issue.

Ingest: `packages/hotdata-ingest` receives OTLP and writes these tables,
including the computed columns ClickStack reads.

Create a connection from the connection form (Backend: Hotdata) or the API.

Not supported yet: PromQL (returns a clear "not supported on Hotdata
connections" error) and histogram percentile charts.

## Using DumboDB instead of MongoDB

[DumboDB](https://github.com/dolthub/dumbodb) speaks the MongoDB wire protocol,
so the API can use it as its metadata store (users, sources, dashboards,
alerts). Point `MONGO_URI` at it and set `MONGO_TTL_INDEXES=false`:

```sh
docker run -p 27017:27017 -v $(pwd)/dumbodb-data:/var/lib/dumbodb \
  dolthub/dumbodb:latest --no-metrics        # --no-metrics: DumboDB sends anonymous usage metrics by default
MONGO_URI=mongodb://localhost:27017/hyperdx MONGO_TTL_INDEXES=false
```

DumboDB does not support TTL indexes, which ClickStack used for session expiry,
team invites (30 days) and alert history (30 days). With
`MONGO_TTL_INDEXES=false` those indexes are created without an expiry, the
session store removes expired sessions itself, and the `mongo-retention` task
(`hyperdx task mongo-retention`) deletes expired invites and alert history; the
production image's entrypoint starts it automatically when
`MONGO_TTL_INDEXES=false`. Set the flag on a fresh server: Mongoose never drops
indexes, so a database that already has the TTL indexes keeps expiring documents
itself. With the interval session cleanup, the sessions collection is scanned
every 10 minutes (it has no `expires` index); sessions stay small. Everything
else in the API's integration suite ran unmodified against DumboDB (see the PR
for the exact runs). DumboDB is pre-1.0 and not yet production-ready by its own
README.

## Deploying on Modal

Modal is the supported host: see `deploy/modal/README.md`. It runs the Next.js
app with the inlined API (`HDX_PREVIEW_INLINE_API=true`), the OTLP receiver
(`packages/hotdata-ingest`), the `check-alerts` and `mongo-retention` crons, and
DumboDB with a Volume. Telemetry lives in Hotdata; metadata is DumboDB with
`MONGO_TTL_INDEXES=false`.

Secret env vars: `MONGO_URI`, `MONGO_CA_PEM`, `MONGO_TTL_INDEXES`,
`EXPRESS_SESSION_SECRET`, `DISABLED_AUTH_METHODS=google,saml`, `FRONTEND_URL`
(the public origin; alert links fail with `Invalid URL` without it),
`INGEST_TOKEN`, `HOTDATA_API_KEY`, `HOTDATA_WORKSPACE`, `HOTDATA_DATABASE`
(optionally `HOTDATA_SCHEMA`).

Notes:

- **Receiver limits.** Each request is loaded to Hotdata before it returns, so
  send large batches. Each load is a full Hotdata publish.
- **Not available:** the OpAMP server, the Go collector (not needed with this
  receiver), and PromQL.
- **`NODE_OPTIONS=--experimental-require-module`** is required: the API's
  CommonJS build `require()`s the ESM-only AI SDK.

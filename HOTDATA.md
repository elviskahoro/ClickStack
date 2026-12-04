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
- `DESCRIBE` and `system.tables` are answered from `information_schema`.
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

## Deploying on Vercel (serverless)

One Vercel project serves everything; there is no always-on process.

| Piece                                 | Where it runs                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js app + Express API             | one Next.js function (`HDX_PREVIEW_INLINE_API=true`, see `agent_docs/development.md`; the flag works in any environment)                                            |
| OTLP receiver                         | Vercel Python Function `api/otlp.py`; `vercel.json` rewrites `/v1/{logs,traces,metrics}` to it, so point a collector's `otlphttp` exporter at the deployment origin |
| Alerts and retention                  | `pages/api/cron/[task].ts` runs one task per request: `check-alerts`, `mongo-retention`                                                                             |
| Telemetry data                        | Hotdata (hosted)                                                                                                                                                    |
| Metadata (users, sources, dashboards) | any MongoDB-compatible server by `MONGO_URI`, e.g. hosted DumboDB with `MONGO_TTL_INDEXES=false`                                                                    |

Project env vars: `HDX_PREVIEW_INLINE_API=true`, `MONGO_URI`,
`MONGO_TTL_INDEXES` (for DumboDB), `EXPRESS_SESSION_SECRET`,
`DISABLED_AUTH_METHODS=google,saml`, `FRONTEND_URL` (the deployment's public
origin; alert notifications build their links from it and fail with
`Invalid URL` without it), `CRON_SECRET` (Vercel sends it as a Bearer token to
cron routes), `INGEST_TOKEN` (collectors send `Authorization: Bearer <token>`),
and for the receiver `HOTDATA_API_KEY`, `HOTDATA_WORKSPACE`, `HOTDATA_DATABASE`
(optionally `HOTDATA_SCHEMA`).

Notes:

- **Schedules.** Vercel Hobby only allows daily crons, so `vercel.json` ships
  only the daily `mongo-retention` cron. Alerts need a per-minute trigger: on
  Pro add `{"path": "/api/cron/check-alerts", "schedule": "* * * * *"}` to
  `crons`, or call that path every minute from any scheduler with
  `Authorization: Bearer $CRON_SECRET`.
- **Receiver limits.** No process to batch in, so each request is loaded to
  Hotdata before it returns; send large batches (a request body is limited to
  about 4.5 MB). Each load is a full Hotdata publish.
- **Not available serverlessly:** the OpAMP server and the Go collector (not
  needed with this receiver), and PromQL.
- **DumboDB cannot run inside the function.** DoltHub is only a clone/push/pull
  remote for DumboDB, not a server, and the release binary needs glibc 2.38 and
  ICU 74 (Vercel's runtime has older ones). The metadata store is a hosted
  DumboDB with TLS and auth; see `deploy/dumbodb/README.md`.
- **`NODE_OPTIONS=--experimental-require-module`** is required on Vercel: the
  API's CommonJS build `require()`s the ESM-only AI SDK, which Vercel's runtime
  rejects without it.
- **Verified on a preview:** the inlined API, the cron route and the OTLP
  receiver all load and run; they reach the database step and fail there only
  because no `MONGO_URI` is set.

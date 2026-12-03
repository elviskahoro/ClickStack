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

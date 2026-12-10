# Notes for future agents: ClickStack on Hotdata, serverless

Findings from porting this fork of ClickStack to run on Hotdata (data), a hosted
DumboDB (metadata) and Vercel (app + API), all without an always-on process
except the DumboDB container. Read `HOTDATA.md` for setup; this file is what we
learned the hard way. Verify anything time-sensitive before relying on it.

## Architecture

| Piece                                                   | Where                                                                                                                             | Notes                                                        |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Next.js app + Express API                               | one Vercel function (`HDX_PREVIEW_INLINE_API=true`)                                                                               | the flag name says "preview"; it works in any environment    |
| Telemetry data                                          | Hotdata (instant database)                                                                                                        | queried with `dialect: "clickhouse"`                         |
| Metadata (users, sources, dashboards, alerts, sessions) | DumboDB 0.9.2 on Railway (`deploy/dumbodb`)                                                                                       | TLS required, auth on, public TCP proxy                      |
| OTLP ingest                                             | Vercel Python Function `api/otlp.py` (`/v1/{logs,traces,metrics}` rewrite), also `packages/hotdata-ingest` as a standalone server |                                                              |
| Alerts                                                  | RWX cron `.rwx/clickstack-check-alerts.yml` calls `/api/cron/check-alerts`                                                        | hourly 07:00-22:00 America/Los_Angeles                       |
| Retention                                               | Vercel cron `/api/cron/mongo-retention` daily                                                                                     | replaces TTL indexes                                         |
| Fix tracking                                            | RWX cron `.rwx/clickstack-hotdata-fix-watch.yml`, `ci/clickstack_hotdata_fix_watch.json`                                          | flags fork issues when the mirrored hotdata-cli issue closes |

Code map: `packages/common-utils/src/clickhouse/hotdata.ts` (HotdataClient),
`hotdataRewrites.ts` (interim SQL rewrites), `packages/api/src/clickhouse.ts`
(`createClickhouseClient`), `routers/api/hotdataProxy.ts` (browser proxy +
test), `serverlessTask.ts` + `packages/app/pages/api/cron/[task].ts` (one-shot
tasks), `packages/app/src/inlineApi.ts` (loads the API in the function),
`mongoCa.ts`, `models/ttl.ts`, `tasks/mongoRetention.ts`.

## Hotdata ClickHouse dialect (hotdata-cli 0.47.0)

The server transpiles ClickHouse SQL (`POST /v1/query`, body
`{sql, dialect:"clickhouse", params}`; headers `Authorization: Bearer`,
`X-Workspace-Id`, `X-Database-Id`). `{name:Type}` params are bound server-side
through `params`; `{x:Identifier}` is not supported (the client inlines it,
quoted).

- **Works:** `count`, `countIf`, `toStartOfInterval`, `hasToken`, `quantile*`
  (to `reservoir_quantile` / `approx_percentile_cont`), `JSONExtract*`,
  `PREWHERE`, `SETTINGS`/`FORMAT` (ignored), `arrayJoin`,
  `toUnixTimestamp64Milli`, `fromUnixTimestamp64Milli`, Map subscripts `m['k']`
  and `mapKeys` on real Map columns, lambdas in
  `arrayMap`/`arrayFilter`/`arrayExists`.
- **Rewritten client-side** (`hotdataRewrites.ts`, delete when upstream closes):
  `bitAnd/Or/Xor` (hotdata-cli#388), `mapContains` (#387), `LIMIT n BY`
  identifier quoting (#386), `hasAny/hasAll`,
  `divide/plus/minus/multiply/negate` (#391), `indexHint` (#394).
- **Unsupported, no workaround:** tuple positional access `x.1/x.2` and the
  `arraySplit` lambda (#389), parametric `*Merge` (`quantileMerge(p)(x)`,
  `histogramMerge`) (#390), `sumForEach`, `arrayCumSum`, element-wise array
  arithmetic, `arrayWithConstant`, `sumMap`, `arrayFirstIndex` lambda (#395),
  PromQL (#396), `ALIAS`/`MATERIALIZED` columns and views (#392), `Map` in
  `CREATE TABLE` (#387). Histogram percentile charts and PromQL therefore do not
  work. `cityHash64(array)` silently returns a struct (#395).
- `WITH FILL`: ClickStack does not emit it (renderer removed upstream), so #385
  is not a blocker.
- **Case:** columns must be created with quoted identifiers (`"ServiceName"`),
  otherwise they fold to lowercase.
- **Maps:** only creatable by loading Parquet with a real map column;
  `CREATE TABLE ... MAP(...)` fails. Loading a Parquet column with an empty name
  returns an opaque 500 (#393).
- **Column types:** JSON results have names only. `HotdataResultSet` infers
  `meta[].type` from values (`inferClickHouseType`); an all-null column becomes
  `Nullable(String)`.
- **System tables:** none. `DESCRIBE` and `system.tables` are answered from
  `information_schema`, other `system.*` return empty (`emulateSystemQuery`).
- **Writes:** `INSERT/CREATE` through the query API are full publishes; batch.
  First load into a table must be `replace`; later ones `append` and must
  include every existing column. A column type cannot change on append.
- The CLI has no ClickHouse-dialect explain; to check what transpiles, run
  `hotdata query "<sql>" --dialect clickhouse`.
- Computed columns ClickStack reads (`*AttributeItems`, `__hdx_materialized_*`,
  `SampleRate`) are written as ordinary columns by the ingest path
  (`packages/hotdata-ingest/src/hotdata_ingest/convert.py`).
- Adding a Hotdata-side fix or filing a gap: file in `hotdata-dev/hotdata-cli`
  (the only public tracker; the server is private), mirror it as an issue here,
  and add the pair to `ci/clickstack_hotdata_fix_watch.json`.

### Technique that found most gaps

Capture the SQL ClickStack actually generates: temporarily patch
`parameterizedQueryToSql` (`common-utils/src/clickhouse/index.ts`) to append its
result to a file under an env var, run the
`renderChartConfig`/`builderToRawSql`/`materializedViews` jest suites, then run
each statement through Hotdata with `--dialect clickhouse` against tables
created from `docker/otel-collector/schema/seed/*.sql` (as Parquet, schema
`default`). Statements that fail only on mock table/column names need stub
tables; classify errors before filing. Roughly 108 of 165 complete SELECTs ran
at the time of writing.

## DumboDB

- DoltHub (`elviskahoro/clickstack`) is only a clone/push/pull remote, not a
  server. `dumboClone` needs `dolt login` credentials in the server environment
  (not set up).
- **TTL indexes are rejected** (`expireAfterSeconds`). `MONGO_TTL_INDEXES=false`
  removes them from team invites, alert history and the session store
  (`autoRemove: 'interval'`, **minutes**, not ms); `mongo-retention` deletes
  expired docs.
- The release binary needs glibc 2.38 and ICU 74 shared libraries and is 187 MB,
  so it cannot run in a Vercel function.
- Image `dolthub/dumbodb:0.9.2`: with a volume, use a data **subdirectory**
  (`DUMBODB_DATA_DIR`), because `lost+found` makes the image skip creating the
  root user. Auth is on when `MONGO_INITDB_ROOT_*` is set. `--no-metrics`
  disables usage reporting.
- TLS needs `--tlsCAFile` and either client certs or
  `--tlsAllowConnectionsWithoutCertificates`. Connect with
  `tls=true&tlsCAFile=...&authSource=admin`. SCRAM works with the default
  mechanism.
- Railway: service `dumbodb` in project `clickstack-dumbodb`, volume at
  `/var/lib/dumbodb`, TCP proxy to 27017. Sleep ("serverless") is enabled but
  the container did not actually sleep in a 14 minute idle test (memory metric
  continuous); a sleeping DB would make the first request slow. `railway up`
  from `deploy/dumbodb` deploys the image.
- The API integration suite ran against DumboDB with only the TTL change. The
  alert/checkAlerts/renderChartConfig suites fail the same way on real MongoDB 5
  in the sandbox (seeded ClickHouse gaps), so they are not DumboDB regressions.

## Vercel

- Project `clickstack-hotdata` (Hobby). **Hobby only allows daily crons**;
  per-minute needs Pro. Deploy fails otherwise.
- Function size limit is 225 MB unzipped (not 250). Next functions here are
  about 9 MB compressed.
- `process.cwd()` in the function is `/var/task/packages/app`; the API build is
  at `/var/task/packages/api/build`. `import('@hyperdx/api/build/x')` fails (no
  extension, no workspace symlink in the function): `inlineApi.ts` uses literal
  `.js` specifiers (so the file tracer includes the build and its deps) and a
  traced-file fallback.
- The CommonJS API `require()`s the ESM-only AI SDK (`ai`, `@ai-sdk/*`);
  Vercel's runtime rejects that (`ERR_REQUIRE_ESM`). Set
  `NODE_OPTIONS=--experimental-require-module`. Reproduce locally with
  `node --no-experimental-require-module -e "require('./build/serverless.js')"`
  after `yarn build:vercel`.
- Env needed: `HDX_PREVIEW_INLINE_API`, `MONGO_URI` (+
  `tlsCAFile=/tmp/mongo-ca.pem`), `MONGO_CA_PEM`, `MONGO_TTL_INDEXES=false`,
  `EXPRESS_SESSION_SECRET`, `DISABLED_AUTH_METHODS=google,saml`, `CRON_SECRET`,
  `INGEST_TOKEN`, `HOTDATA_*`, `FRONTEND_URL` (**required**: alert links are
  built from it and the notification fails with `Invalid URL` otherwise),
  `NODE_OPTIONS`.
- Preview deployments are behind SSO. Use the project's protection-bypass secret
  (`x-vercel-protection-bypass`) for scripted calls. `vercel curl` also works. A
  stable name needs
  `vercel alias set <deployment> clickstack-hotdata-staging.vercel.app` after
  every deploy. Production has not been deployed.
- The Python receiver has a 4.5 MB body limit and no process to batch in; each
  request is a Hotdata publish.
- `vercel logs --deployment <url> --json` works; logs lag by several seconds.
- Deploys take about 5-6 minutes. Run them detached (`nohup ... &`) and poll;
  foreground commands over about 9 minutes are killed.

## Alerts

- The check runs only when `/api/cron/check-alerts` is called (Bearer
  `CRON_SECRET`). Interval is the lookback window, not the run frequency. A new
  alert has no history, so it first evaluates at the next window boundary after
  creation.
- Verified end to end: alert on a saved search, evaluated on Hotdata, delivered
  to a generic webhook. Not verified: Slack/incident.io, tile alerts, non-log
  sources.

## RWX, CI and process

- RWX org `elviskahoro` (token env `RWX_ACCESS_TOKEN_ELVISKAHORO`). Roborev is
  the pre-push gate for this repo (`rwx run .rwx/roborev.yml --wait`); pullfrog
  is the PR gate (status `RWX: pullfrog-approval`). Both read the `code-review`
  vault, which allows this repo. Pullfrog findings are sometimes wrong (it once
  misread a minutes value as ms); verify against the source, then clarify the
  code or reply on the PR. Roborev can fail on transient npm errors (`ETARGET`);
  retry.
- Repo formatter is **oxfmt** (`npx oxfmt <files>`), not prettier; prettier
  rewrites quotes across files.
- Locked RWX vaults are not readable from CLI runs on branches, even with a
  matching branch pattern. Grant a user
  (`rwx vaults access allow --vault V --email E --allow-for 2h`) to test, then
  the cron on `main` reads it. Create vaults with `rwx vaults create`, set
  secrets with `--file` (dotenv) so values never hit argv.
- `rwx sandbox` (`.rwx/sandbox.yml`) runs Docker integration tests: bring up
  `docker-compose.ci.yml` services (`db`, `ch-server`), seed ClickHouse with
  `scripts/seed-ci-clickhouse.py`, use `127.0.0.1` not `localhost` (IPv6
  resets), build `common-utils` first. The DocumentDB image builds from source
  (about 10 minutes). Do not `pkill -f jest` inside `bash -c` (kills itself).
- Docker is not available in Conductor VMs; Dagger programs (`ci/main.py`) only
  run in RWX.
- Merge policy agreed with the owner: merge a PR once its checks pass, without
  asking. Ask before starting the local docker-compose work (#19). Browser
  checks are out of scope for agents (#20).
- Infisical secret names (no values here): Hotdata key `HOTDATA_API_KEY`
  (`/ai`), `VERCEL_TOKEN` and `RAILWAY_API_TOKEN` (`/elviskahoro`). Infisical
  rate-limits (429) if you fetch a secret per command; fetch once.

## Open work (see the GitHub issues)

- #19 docker-compose stack (ask the owner first) and #20 manual browser check;
  the connection form (#18) is done.
- Hotdata-side gaps #1-#10, #24, #26 (the fix-watch cron comments on them when
  upstream closes).
- #31: the DumboDB container is live and embedding is gone; only the DoltHub
  backup (needs `dolt login` credentials in the container) remains, so retitle
  it.
- Promote Vercel to production; an app-scoped DumboDB user (the API uses root
  today); DoltHub backup of DumboDB; exponential histogram and summary ingest.

# Hosting ClickStack on Modal

The supported deployment (Vercel was dropped). Telemetry still lives in Hotdata.
Run everything from the repo root.

| Piece       | Modal function    | Notes                                                                                                        |
| ----------- | ----------------- | ------------------------------------------------------------------------------------------------------------ |
| UI + API    | `web`             | `next start` with `HDX_PREVIEW_INLINE_API=true`; scales to zero                                              |
| OTLP ingest | `ingest`          | `POST <ingest-url>/v1/{logs,traces,metrics}`, `Authorization: Bearer $INGEST_TOKEN`; separate URL from `web` |
| Alerts      | `check_alerts`    | `modal.Cron` every minute; no Vercel/RWX cron needed                                                         |
| Retention   | `mongo_retention` | daily 03:00 UTC                                                                                              |
| Metadata DB | `dumbodb`         | one always-on container, data on Volume `clickstack-dumbodb-data`                                            |

## Deploy

1. Secrets
   - `modal secret create clickstack` with the Vercel env list in `HOTDATA.md`
     (`MONGO_URI`, `MONGO_CA_PEM`, `MONGO_TTL_INDEXES=false`,
     `EXPRESS_SESSION_SECRET`, `DISABLED_AUTH_METHODS`, `FRONTEND_URL`,
     `INGEST_TOKEN`, `HOTDATA_*`). `CRON_SECRET` is not needed: crons call the
     task runner directly.
   - `modal secret create clickstack-dumbodb` with `MONGO_INITDB_ROOT_USERNAME`,
     `MONGO_INITDB_ROOT_PASSWORD`, `DUMBODB_TLS_CERT_KEY_PEM`,
     `DUMBODB_TLS_CA_PEM` (generate with `deploy/dumbodb/gen_pki.py`).
2. `modal deploy deploy/modal/app.py` (needs a current client:
   `pip install -U modal`, Python 3.11+; older clients are rejected by the image
   builder). Then `modal run deploy/modal/app.py::dumbodb_address` prints
   `DUMBODB_ADDRESS=host:port`.
3. Set `MONGO_URI` with a literal `{ADDR}` placeholder instead of the host
   (`mongodb://root:<pw>@{ADDR}/hyperdx?tls=true&tlsCAFile=/tmp/mongo-ca.pem&authSource=admin`).
   DumboDB publishes its tunnel address to Dict `clickstack-dumbodb-address` on
   each start, and `web` and the crons substitute it at startup. Set
   `FRONTEND_URL` to the `web` URL.

## Caveats

- The DumboDB tunnel host and port change when the container restarts (every
  `modal deploy`). A `web` container exits on its own within ~10s of the Dict
  address changing (`_exit_when_dumbodb_moves` in `app.py`) and Modal starts a
  fresh one, so a request in flight at that moment returns a 500. Containers
  started before that code existed can keep the old address and return 503 until
  stopped (`modal container stop --yes <id>`; never the DumboDB one).
  `gen_pki.py` certificates cover `*.modal.host`.
- `FRONTEND_URL` must be the https `web` URL. Modal's proxy forwards
  `X-Forwarded-Proto: http`, so the API treats the request as https itself
  (`api-app.ts`); without that the secure session cookie is dropped and login
  yields no session.
- Deploys: `.github/workflows/modal-deploy.yml` runs
  `modal deploy deploy/modal/app.py` on pushes to `main` that touch
  `deploy/modal/**`, `packages/{api,app,common-utils,hotdata-ingest}/**` or the
  workflow, and on manual dispatch (a build takes 5-7 minutes). Runs queue and
  never cancel. It then GETs `<web>/api/health` and the ingest URL for ~2
  minutes (retrying, since the first request can 500 while the old `web`
  container exits). Required repo secrets: `MODAL_TOKEN_ID`,
  `MODAL_TOKEN_SECRET`. The `*.modal.run` URLs are hardcoded in the workflow
  `env`. `.rwx/modal-deploy.yml` does the same on demand
  (`rwx run .rwx/modal-deploy.yml --wait`, vault `clickstack-modal`, now locked
  to `main` plus your user for CLI runs). Its push trigger is off: RWX push
  runs on this repo have no `github` context and are denied the vault, which
  points at the RWX GitHub App not covering this repo.
  Manual deploy: `pip install -U modal`, set the same two variables,
  `modal deploy deploy/modal/app.py`.
- The post-deploy 500 is not fixed in code: the watchdog's `os._exit(0)` is what
  ends the stale container, and draining it gracefully would need Modal-side
  lifecycle changes. The smoke check retries instead.
- Data persists across deploys: DumboDB stores it on Volume
  `clickstack-dumbodb-data`.
- Backups for DumboDB are still not set up (issue #31).
- Tested on Modal (Dec 2026): image build, `web` (UI + API), `ingest` auth, both
  crons, and DumboDB over the TCP tunnel. Not tested: sending real telemetry to
  Hotdata, or alerts with real data.

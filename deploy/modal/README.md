# Hosting ClickStack on Modal

Alternative to the Vercel deployment; pick one. Same env vars, same code, no changes to the Vercel setup.
Telemetry still lives in Hotdata. Run everything from the repo root.

| Piece | Modal function | Notes |
| --- | --- | --- |
| UI + API | `web` | `next start` with `HDX_PREVIEW_INLINE_API=true`; scales to zero |
| OTLP ingest | `ingest` | `POST <ingest-url>/v1/{logs,traces,metrics}`, `Authorization: Bearer $INGEST_TOKEN`; separate URL from `web` |
| Alerts | `check_alerts` | `modal.Cron` every minute; no Vercel/RWX cron needed |
| Retention | `mongo_retention` | daily 03:00 UTC |
| Metadata DB | `dumbodb` | one always-on container, data on Volume `clickstack-dumbodb-data` |

## Deploy

1. Secrets
   - `modal secret create clickstack` with the Vercel env list in `HOTDATA.md`
     (`MONGO_URI`, `MONGO_CA_PEM`, `MONGO_TTL_INDEXES=false`, `EXPRESS_SESSION_SECRET`,
     `DISABLED_AUTH_METHODS`, `FRONTEND_URL`, `INGEST_TOKEN`, `HOTDATA_*`).
     `CRON_SECRET` is not needed: crons call the task runner directly.
   - `modal secret create clickstack-dumbodb` with `MONGO_INITDB_ROOT_USERNAME`,
     `MONGO_INITDB_ROOT_PASSWORD`, `DUMBODB_TLS_CERT_KEY_PEM`, `DUMBODB_TLS_CA_PEM`
     (generate with `deploy/dumbodb/gen_pki.py`).
2. `modal deploy deploy/modal/app.py` (needs a current client: `pip install -U modal`, Python 3.11+; older clients are rejected by the image builder). Then `modal run deploy/modal/app.py::dumbodb_address` prints `DUMBODB_ADDRESS=host:port`.
3. Set `MONGO_URI` to that address (`tls=true&tlsCAFile=/tmp/mongo-ca.pem&authSource=admin`),
   set `FRONTEND_URL` to the `web` URL, and redeploy.

## Caveats

- The DumboDB tunnel host and port are assigned by Modal and can change when the container restarts.
  The certificate must cover that host (the Railway certificate from `gen_pki.py` does not cover `*.modal.host`; add it to the SANs, or connect with `tlsAllowInvalidHostnames=true`, which weakens TLS).
  If this is a problem, keep DumboDB on Railway and point `MONGO_URI` at it; everything else works the same.
- Backups for DumboDB are still not set up (issue #31).
- Tested on Modal (Dec 2026): image build, `web` (UI + API), `ingest` auth, both crons, and DumboDB over the TCP tunnel. Not tested: sending real telemetry to Hotdata, or alerts with real data.

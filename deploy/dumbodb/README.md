# Hosted DumboDB (metadata store)

ClickStack has no always-on app process, so its MongoDB-compatible metadata
store runs here: [DumboDB](https://github.com/dolthub/dumbodb) 0.9.2 in a
container with a volume, TLS required and auth on. DumboDB cannot run inside a
Vercel function (its release binary needs glibc 2.38 and ICU 74), and DoltHub is
only a clone/push/pull remote for it, not a server.

Deployed on Railway as the `dumbodb` service with a volume at `/var/lib/dumbodb`
and a TCP proxy to port 27017.

## Variables (service)

| Variable                                                    | Value                             |
| ----------------------------------------------------------- | --------------------------------- |
| `MONGO_INITDB_ROOT_USERNAME` / `MONGO_INITDB_ROOT_PASSWORD` | root user, created on first start |
| `DUMBODB_TLS_CERT_KEY_PEM`                                  | `server.pem` from `gen_pki.py`    |
| `DUMBODB_TLS_CA_PEM`                                        | `ca.pem` from `gen_pki.py`        |

The entrypoint writes the PEMs to `/tmp` and starts DumboDB with
`--tlsMode requireTLS --no-metrics`, using a `data/` subdirectory of the volume
(the volume root holds `lost+found`, which makes the image skip creating the
root user).

## Deploy

```sh
uv run --with cryptography python deploy/dumbodb/gen_pki.py /tmp/pki
railway init -n clickstack-dumbodb
railway add -s dumbodb -v MONGO_INITDB_ROOT_USERNAME=root -v MONGO_INITDB_ROOT_PASSWORD=<random> \
  -v "DUMBODB_TLS_CERT_KEY_PEM=$(cat /tmp/pki/server.pem)" -v "DUMBODB_TLS_CA_PEM=$(cat /tmp/pki/ca.pem)"
railway service link dumbodb && railway volume add -m /var/lib/dumbodb
(cd deploy/dumbodb && railway up --ci -s dumbodb)
# then create a TCP proxy to port 27017 (dashboard, or the tcpProxyCreate mutation)
```

## App side

```
MONGO_URI=mongodb://root:<password>@<proxy-host>:<proxy-port>/hyperdx?authSource=admin&tls=true&tlsCAFile=/tmp/mongo-ca.pem
MONGO_CA_PEM=<contents of ca.pem>      # written to /tmp/mongo-ca.pem at start
MONGO_TTL_INDEXES=false
NODE_OPTIONS=--experimental-require-module   # the ESM-only AI SDK is require()d by the CommonJS API build
```

## Backup and versioning

The Modal Volume `clickstack-dumbodb-data` (or the Railway volume, for the
Railway deployment) is the only copy of the data. DumboDB can push it to the
DoltHub remote `elviskahoro/clickstack` with the `dumboPush` command (and
restore with `dumboPull`/`dumboClone`), but DoltHub remotes need Dolt
credentials (`dolt login`) in the server environment. That is not set up, so
there is no automated backup yet: until it is, take a manual `dumboPush` from a
session with credentials before risky changes. The app does not embed DumboDB;
it only sets `MONGO_URI`.

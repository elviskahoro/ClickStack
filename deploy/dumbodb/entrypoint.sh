#!/bin/sh
# Writes the TLS material from env vars, then hands over to the image's own
# entrypoint (which creates the root user from MONGO_INITDB_ROOT_* on first start).
set -eu
: "${DUMBODB_TLS_CERT_KEY_PEM:?server certificate + private key (PEM)}"
: "${DUMBODB_TLS_CA_PEM:?CA certificate (PEM)}"
: "${MONGO_INITDB_ROOT_USERNAME:?}"
: "${MONGO_INITDB_ROOT_PASSWORD:?}"
# A volume root holds lost+found, which the image reads as "not a fresh data dir"
# and so skips creating the root user; use a subdirectory of the volume.
DATA_DIR="${DUMBODB_DATA_DIR:-/var/lib/dumbodb/data}"
mkdir -p "$DATA_DIR"
TLS_DIR=/tmp/dumbodb-tls
mkdir -p "$TLS_DIR"
# The server drops privileges before reading these, so they must be readable by it;
# the container is single-tenant and the files live in its private /tmp.
umask 022
printf '%s\n' "$DUMBODB_TLS_CERT_KEY_PEM" > "$TLS_DIR/server.pem"
printf '%s\n' "$DUMBODB_TLS_CA_PEM" > "$TLS_DIR/ca.pem"
exec tini -- /usr/local/bin/docker-entrypoint.sh dumbodb \
  --no-metrics \
  --data-dir "$DATA_DIR" \
  --tlsMode requireTLS \
  --tlsCertificateKeyFile "$TLS_DIR/server.pem" \
  --tlsCAFile "$TLS_DIR/ca.pem" \
  --tlsAllowConnectionsWithoutCertificates \
  "$@"

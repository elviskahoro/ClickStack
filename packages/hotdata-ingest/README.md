# hotdata-ingest

OTLP/HTTP receiver that loads ClickStack's OTel tables into a Hotdata instant
database, replacing the ClickHouse exporter in the OpenTelemetry Collector.

- Accepts `POST /v1/logs`, `/v1/traces`, `/v1/metrics` as `application/json` or
  `application/x-protobuf` (gzip ok). `GET /healthz` for probes.
- Writes the same columns as ClickStack's `otel_logs`, `otel_traces`,
  `otel_metrics_gauge`, `otel_metrics_sum`, `otel_metrics_histogram` and
  `hyperdx_sessions` tables, including real
  `Map(String,String)` attribute columns (created through Parquet loads, the
  only way Hotdata creates Map columns).
- Batches rows (10k rows or 5 s per table), uploads Parquet to object storage,
  and appends it with a managed-table load. A failed load keeps the rows and
  returns 503 so the sender retries.
- Creates missing tables on first flush with an empty `replace` load.

## Run

```sh
export HOTDATA_API_KEY=... HOTDATA_WORKSPACE=... HOTDATA_DATABASE=...
export INGEST_TOKEN=...   # required; senders send `Authorization: Bearer <token>`
# optional: HOTDATA_SCHEMA=default HOTDATA_API_URL=... PORT=4318
#           BATCH_MAX_ROWS=10000 BATCH_MAX_AGE_S=5
uv run hotdata-ingest
```

Collector side:

```yaml
exporters:
  otlphttp/hotdata:
    endpoint: http://hotdata-ingest:4318
    encoding: json   # or proto
    headers:
      Authorization: Bearer ${env:INGEST_TOKEN}
service:
  pipelines:
    logs:    { receivers: [otlp], exporters: [otlphttp/hotdata] }
    traces:  { receivers: [otlp], exporters: [otlphttp/hotdata] }
    metrics: { receivers: [otlp], exporters: [otlphttp/hotdata] }
```

Then create a ClickStack connection with `backend: hotdata` (see `HOTDATA.md`)
and sources pointing at schema `default`.

- Writes ClickStack's computed columns as ordinary columns, since Hotdata has
  none: `*AttributeItems` (`key=value` lists), `__hdx_materialized_*` and
  `SampleRate`.
- Routes rrweb session-replay logs (`rr-web.event` attribute) to
  `hyperdx_sessions`, the same rule as the collector config.

## Not covered

- Exponential histogram and summary metrics are dropped.
- Histogram rows load, but ClickStack's histogram percentile query cannot run
  on Hotdata yet (tracked in this repo's issues).
- No rollup tables.
- Auth is one shared bearer token (`INGEST_TOKEN`); there is no TLS, so run it on a private network or behind a TLS proxy.
- Each flush is a full Hotdata publish, so keep batches large.

## Test

```sh
uv run pytest
```

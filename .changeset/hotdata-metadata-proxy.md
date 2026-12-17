---
'@hyperdx/app': patch
---

fix: route Hotdata connection queries from the metadata singleton and other
non-hook clients through the Hotdata proxy. They previously hit the ClickHouse
proxy and failed with an empty `ClickHouseQueryError` (e.g. `DESCRIBE
main.otel_logs` on the Logs source).

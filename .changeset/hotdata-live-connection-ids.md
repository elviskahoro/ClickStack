---
'@hyperdx/app': patch
---

fix: `useClickhouseClient` no longer overrides the shared Hotdata connection
set with one that is empty until connections load, which sent chart and
search queries to the ClickHouse proxy (404).

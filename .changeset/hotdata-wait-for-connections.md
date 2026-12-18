---
'@hyperdx/app': patch
'@hyperdx/common-utils': patch
---

fix: queries issued before connections load wait for them, so Hotdata
connections are not sent to the ClickHouse proxy (404) during page load.

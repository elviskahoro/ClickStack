---
'@hyperdx/common-utils': patch
---

fix: emulate `system.tables` queries whose identifiers arrive quoted, and
answer the onboarding checklist's `sum(total_rows)` by counting the source
tables on Hotdata. It previously returned a 500 on every search and chart page.

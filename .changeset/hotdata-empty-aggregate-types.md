---
'@hyperdx/common-utils': patch
---

fix: type empty Hotdata aggregate columns (including aliased ones) from the
SELECT expression so RED charts over an empty window render instead of failing
with "No value columns found".

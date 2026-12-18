---
'@hyperdx/common-utils': patch
---

fix: stream Hotdata results for `JSONCompactEachRowWithNamesAndTypes` as a
names row, a types row, then one array per row, which the search results table
requires (it rendered blank cells), and type arithmetic over aggregate aliases
as numeric so the Errors chart renders on an empty window.

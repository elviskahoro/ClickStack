---
'@hyperdx/common-utils': patch
---

fix: name unaliased Hotdata result columns the way ClickHouse does (the SELECT
expression text) so the results table can match columns to rows, and answer
`EXPLAIN ESTIMATE` locally instead of failing with a 500.

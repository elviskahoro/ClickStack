---
'@hyperdx/app': patch
---

fix: load the inlined API in the Vercel function with explicit `.js` specifiers
and a traced-file fallback, so the API build and its dependencies are included
and found on Node 24+.

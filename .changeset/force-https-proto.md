---
'@hyperdx/api': patch
---

fix: add `HDX_FORCE_HTTPS_PROTO` so login works behind hosts that terminate TLS but forward `x-forwarded-proto: http` (Modal).

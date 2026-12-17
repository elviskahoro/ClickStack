---
'@hyperdx/api': patch
---

fix: set the session cookie behind a TLS-terminating proxy that forwards
`X-Forwarded-Proto: http` (Modal). With an https `FRONTEND_URL` the secure
cookie was dropped and login produced no session.

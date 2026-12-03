---
'@hyperdx/app': patch
'@hyperdx/api': patch
---

feat: run scheduled API tasks (`check-alerts`, `mongo-retention`) from Vercel
Cron or any scheduler through `/api/cron/[task]`, and receive OTLP as a Vercel
Python Function that loads into Hotdata.

---
'@hyperdx/api': patch
---

feat: support MongoDB-compatible servers without TTL indexes (such as DumboDB)
via `MONGO_TTL_INDEXES=false`. Expiry of sessions, team invites and alert
history then runs in-process, and a new `mongo-retention` task deletes expired
invites and alert history.

---
'@hyperdx/api': patch
---

feat: write `MONGO_CA_PEM` to a file at startup so `MONGO_URI` can pin a CA with
`tlsCAFile` in serverless functions, and add a Dockerfile and setup notes for a
hosted DumboDB (`deploy/dumbodb`).

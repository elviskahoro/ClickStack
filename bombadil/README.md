# Bombadil

[Bombadil](https://github.com/antithesishq/bombadil) explores the deployed
ClickStack web app, signed in as the admin, and checks `specification.ts`.

- **Safe by construction:** actions only navigate the data pages (search, chart,
  dashboards, alerts, sessions, service map, services), scroll, and press "Run".
  Nothing creates, edits or deletes team data.
- **Properties:** default HTTP-error and unhandled-rejection checks, no uncaught
  exceptions, no visible `ClickHouseQueryError` / "Something went wrong", and
  the session never falls back to `/login`.
- **Run locally:**
  `CLICKSTACK_ADMIN_EMAIL=… CLICKSTACK_ADMIN_PASSWORD=… bombadil/run.sh` (needs
  `bombadil`, Chrome, `jq`, `npm`; `ORIGIN` overrides the target, `TIME_LIMIT`
  defaults to 2m). The session cookie is redacted from output.
- **In CI:** `.rwx/bombadil.yml` runs on every push to `main` and via `rwx run .rwx/bombadil.yml --wait` from `main`. The
  credentials live in the RWX vault `clickstack-bombadil`, readable from `main`
  only. `rwx sandbox exec -- bombadil/run.sh` works for ad-hoc runs once the
  vault secrets are exported.
- Chrome and Bombadil are pinned and checksum-verified in `.rwx/bombadil.yml`
  and `.rwx/sandbox.yml`; bump versions and sha256 together.

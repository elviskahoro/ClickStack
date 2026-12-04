"""Trigger one alert evaluation on the deployed ClickStack.

Vercel has no always-on process, so alerts run when something calls
`/api/cron/check-alerts` (see packages/app/pages/api/cron/[task].ts). This is that
caller, run on a schedule by .rwx/clickstack-check-alerts.yml.

Env: CLICKSTACK_URL (base URL, no trailing slash), CRON_SECRET, and optionally
VERCEL_PROTECTION_BYPASS for deployments behind Vercel's SSO protection.
Never prints the secrets or the response beyond status and a short body.
"""

from __future__ import annotations

import http.client
import os
import sys
import urllib.parse

TIMEOUT_S = 330  # the route allows 300 s


def main() -> int:
    base = os.environ.get("CLICKSTACK_URL", "").rstrip("/")
    secret = os.environ.get("CRON_SECRET", "")
    if not base or not secret:
        print("ERROR: CLICKSTACK_URL and CRON_SECRET are required", file=sys.stderr)
        return 2
    parsed = urllib.parse.urlparse(base)
    if parsed.scheme != "https" or not parsed.hostname:
        print("ERROR: CLICKSTACK_URL must be an https URL", file=sys.stderr)
        return 2
    headers = {"Authorization": f"Bearer {secret}"}
    bypass = os.environ.get("VERCEL_PROTECTION_BYPASS", "")
    if bypass:
        headers["x-vercel-protection-bypass"] = bypass
    conn = http.client.HTTPSConnection(parsed.hostname, timeout=TIMEOUT_S)
    try:
        conn.request("GET", f"{parsed.path}/api/cron/check-alerts", headers=headers)
        resp = conn.getresponse()
        body = resp.read(2000).decode(errors="replace")
    except (OSError, http.client.HTTPException) as err:
        print(f"ERROR: request failed: {err}", file=sys.stderr)
        return 1
    finally:
        conn.close()
    print(f"check-alerts: HTTP {resp.status} {body[:300]}")
    return 0 if resp.status == 200 else 1


if __name__ == "__main__":
    sys.exit(main())

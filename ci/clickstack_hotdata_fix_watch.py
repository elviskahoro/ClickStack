"""Flag ClickStack-fork issues whose upstream Hotdata issue has closed.

For each pair in clickstack_hotdata_fix_watch.json: if the upstream issue is closed and
the fork issue is still open without the `upstream-fixed` label, comment with the
next steps and add the label. It never closes the fork issue: a person (or agent)
removes the interim workaround and re-runs the SQL corpus first.
Dry run by default; --apply writes. Reads need no token; --apply needs GH_TOKEN
with issues:write on the fork. Never prints the token.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import sys
from pathlib import Path
from typing import Any

CONFIG = Path(__file__).resolve().parent / "clickstack_hotdata_fix_watch.json"


class ApiError(Exception):
    """Transport failure or non-2xx response from the GitHub API."""


def _request(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "clickstack-hotdata-fix-watch",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    token = os.environ.get("GH_TOKEN", "")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    payload = json.dumps(body) if body is not None else None
    if payload is not None:
        headers["Content-Type"] = "application/json"
    conn = http.client.HTTPSConnection("api.github.com", timeout=60)
    try:
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        text = resp.read().decode()
    except (OSError, http.client.HTTPException) as err:
        raise ApiError(f"github API unreachable: {err}") from err
    finally:
        conn.close()
    if not 200 <= resp.status < 300:
        raise ApiError(f"github API {resp.status} on {method} {path}: {text[:300]}")
    return json.loads(text) if text else {}


def _comment(upstream: str, number: int, url: str) -> str:
    return (
        f"Upstream {upstream}#{number} is closed ({url}).\n\n"
        "Next steps:\n"
        "- Remove the interim workaround for this gap from "
        "`packages/common-utils/src/clickhouse/hotdata.ts` / `hotdataRewrites.ts`, if one exists.\n"
        "- Re-run the captured-SQL corpus against a Hotdata build that includes the fix "
        "and confirm the affected statements pass.\n"
        "- Close this issue.\n\n"
        "Posted by the clickstack-hotdata-fix-watch pipeline."
    )


def sync(apply: bool) -> int:
    cfg = json.loads(CONFIG.read_text())
    fork, upstream, label = cfg["fork"], cfg["upstream"], cfg["label"]
    if apply and not os.environ.get("GH_TOKEN"):
        print("ERROR: --apply needs GH_TOKEN", file=sys.stderr)
        return 1
    failures = 0
    for pair in cfg["pairs"]:
        f, u = pair["fork"], pair["upstream"]
        try:
            up = _request("GET", f"/repos/{upstream}/issues/{u}")
            fk = _request("GET", f"/repos/{fork}/issues/{f}")
            labels = {x["name"] for x in fk.get("labels", [])}
            if up["state"] != "closed":
                print(f"{fork}#{f}: upstream {u} still open")
            elif fk["state"] != "open" or label in labels:
                print(f"{fork}#{f}: upstream {u} closed, already handled")
            elif not apply:
                print(f"{fork}#{f}: upstream {u} CLOSED -> would comment + label (dry run)")
            else:
                _request(
                    "POST",
                    f"/repos/{fork}/issues/{f}/comments",
                    {"body": _comment(upstream, u, up["html_url"])},
                )
                _request("POST", f"/repos/{fork}/issues/{f}/labels", {"labels": [label]})
                print(f"{fork}#{f}: upstream {u} CLOSED -> commented + labeled")
        except (ApiError, KeyError) as err:
            failures += 1
            print(f"{fork}#{f}: ERROR {err}", file=sys.stderr)
    return 1 if failures else 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    sys.exit(sync(parser.parse_args().apply))


if __name__ == "__main__":
    main()

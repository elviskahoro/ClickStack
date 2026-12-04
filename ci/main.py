"""CI entry point: one subcommand per check, each runs inside a Dagger container.

Run: ci/run.sh <subcommand>   (wraps `dagger run python ci/main.py <subcommand>`)

Subcommands:
  check-alerts
      Call the deployed app's /api/cron/check-alerts once (Vercel has no scheduler on
      Hobby). Env: CLICKSTACK_URL, CRON_SECRET, optional VERCEL_PROTECTION_BYPASS.
  clickstack-hotdata-fix-watch [--apply]
      Comment on and label this repo's issues whose upstream Hotdata issue
      (hotdata-dev/hotdata-cli) has closed; pairs in
      ci/clickstack_hotdata_fix_watch.json. Dry run unless --apply; --apply needs GH_TOKEN.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import anyio
import dagger
from dagger import dag

CI_DIR = Path(__file__).resolve().parent
# Digest-pinned so the image cannot change under us.
PYTHON_IMAGE = (
    "python:3.13-slim@sha256:"
    "6771159cd4fa5d9bba1258caf0b82e6b73458c694d178ad97c5e925c2d0e1a91"
)


async def fix_watch(apply: bool) -> None:
    src = dag.host().directory(
        str(CI_DIR),
        include=[
            "clickstack_hotdata_fix_watch.py",
            "clickstack_hotdata_fix_watch.json",
        ],
    )
    ctr = (
        dag.container()
        .from_(PYTHON_IMAGE)
        .with_directory("/app", src)
        .with_workdir("/app")
    )
    token = os.environ.get("GH_TOKEN", "").strip()
    if token:
        ctr = ctr.with_secret_variable("GH_TOKEN", dag.set_secret("gh", token))
    args = ["python", "clickstack_hotdata_fix_watch.py"] + (
        ["--apply"] if apply else []
    )
    print(await ctr.with_exec(args).stdout(), end="")


async def check_alerts() -> None:
    src = dag.host().directory(str(CI_DIR), include=["check_alerts.py"])
    ctr = (
        dag.container()
        .from_(PYTHON_IMAGE)
        .with_directory("/app", src)
        .with_workdir("/app")
        .with_env_variable("CLICKSTACK_URL", os.environ.get("CLICKSTACK_URL", ""))
        .with_secret_variable(
            "CRON_SECRET", dag.set_secret("cron", os.environ.get("CRON_SECRET", ""))
        )
    )
    bypass = os.environ.get("VERCEL_PROTECTION_BYPASS", "")
    if bypass:
        ctr = ctr.with_secret_variable(
            "VERCEL_PROTECTION_BYPASS", dag.set_secret("bypass", bypass)
        )
    print(await ctr.with_exec(["python", "check_alerts.py"]).stdout(), end="")


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check-alerts")
    fw = sub.add_parser("clickstack-hotdata-fix-watch")
    fw.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    async with dagger.connection(dagger.Config(log_output=sys.stderr)):
        if args.cmd == "check-alerts":
            await check_alerts()
        elif args.cmd == "clickstack-hotdata-fix-watch":
            await fix_watch(args.apply)


if __name__ == "__main__":
    anyio.run(main)

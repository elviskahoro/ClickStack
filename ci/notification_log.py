#!/usr/bin/env -S uv run --script
# trunk-ignore-all(pyrefly/missing-import)
# /// script
# requires-python = ">=3.13"
# dependencies = ["dagger-io==0.21.10"]
# ///
"""Dagger pipeline that logs an RWX notification payload.

    NOTIFICATION='{"eventName":"run_completed",...}' \
        dagger run uv run ci/notification_log.py

Reads the JSON payload from NOTIFICATION and prints it, plus the main fields,
from a container. .rwx/notification-log.yml runs it on a notification dispatch.
"""

from __future__ import annotations

import os
import sys

import anyio
import dagger
from dagger import dag

JQ_IMAGE = "ghcr.io/jqlang/jq:1.7.1"

SUMMARY_FILTER = """
"event:     \\(.eventName)",
"run:       \\(.runId) \\(.runUrl)",
"title:     \\(.title)",
"branch:    \\(.branch)",
"commit:    \\(.commitSha)",
"pr:        \\(.pullRequestUrl)",
"result:    \\(.resultStatus)",
"execution: \\(.executionStatus)"
"""


async def main() -> None:
    notification = os.environ.get("NOTIFICATION", "")
    if not notification:
        sys.exit("NOTIFICATION is not set")
    payload = dag.directory().with_new_file("notification.json", notification)
    base = (
        dag.container()
        .from_(JQ_IMAGE)
        .with_directory("/in", payload)
        .with_workdir("/in")
    )
    async with dagger.connection(dagger.Config(log_output=sys.stderr)):
        pretty = await base.with_exec(
            ["/jq", ".", "notification.json"],
            use_entrypoint=False,
        ).stdout()
        summary = await base.with_exec(
            ["/jq", "-r", SUMMARY_FILTER, "notification.json"],
            use_entrypoint=False,
        ).stdout()
    print(pretty)
    print(summary)


anyio.run(main)

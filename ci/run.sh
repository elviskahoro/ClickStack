#!/usr/bin/env bash
# Run a CI subcommand under the Dagger engine. Same command locally and in RWX.
# Usage: ci/run.sh clickstack-hotdata-fix-watch [--apply]
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
exec dagger run uv run --frozen --project ci python ci/main.py "$@"

#!/usr/bin/env bash
# Drive lane n's headless browser: ux.sh <n> <playwright-cli command...>
#   ux.sh 2 open http://127.0.0.1:5182/   ux.sh 2 snapshot   ux.sh 2 click e14   ux.sh 2 console   ux.sh 2 --help
# The CLI is fetched on demand, never installed into the repo (AGENTS.md: no Playwright dependency).
HERE="$(cd "$(dirname "$0")" && pwd)"; N=${1:?lane number}; shift
PLAYWRIGHT_CLI="@playwright/cli@0.1.26"
cd "$HERE" && exec npx --yes "$PLAYWRIGHT_CLI" -s="lane$N" "$@"

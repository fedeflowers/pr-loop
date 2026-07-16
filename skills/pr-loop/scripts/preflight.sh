#!/usr/bin/env bash
# Generic integration preflight for the pr-loop integration gate.
#
# Runs the `integration_preflight` command from the pr-loop config (if set) — e.g. a cloud
# auth check/login, a docker-compose up, or a service health probe. Empty config = no-op.
#
# Usage: preflight.sh "<preflight command>"
# The skill passes the resolved command from the config; an empty argument is a clean skip.
set -euo pipefail

CMD="${1:-}"

if [[ -z "$CMD" ]]; then
    echo "no integration_preflight configured — skipping"
    exit 0
fi

echo "running integration preflight: $CMD"
# shellcheck disable=SC2086
eval "$CMD"
echo "preflight ok"

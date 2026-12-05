#!/usr/bin/env bash
# Termux bootstrap for the Stage 2 GitHub task relay. Rp0; no paid service.
# One explicit command: bash scripts/relay-termux-bootstrap.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v gh >/dev/null 2>&1; then
  echo "GH_CLI_REQUIRED: install gh (pkg install gh) before running the relay." >&2
  exit 2
fi
# Never print, echo or persist the token. gh auth status output is discarded.
if ! gh auth status >/dev/null 2>&1; then
  echo "AUTH_REQUIRED: run 'gh auth login' with least-privilege scopes first." >&2
  exit 3
fi
node scripts/relay-foreground.mjs --once --dry-run

echo "NEXT (BOS, on device): verify the redacted JSON above, then wire an"
echo "authorised Stage 2 OpenCode worker. Background/Doze persistence is NOT"
echo "claimed: Android may stop the process on reboot, force-stop or Doze."

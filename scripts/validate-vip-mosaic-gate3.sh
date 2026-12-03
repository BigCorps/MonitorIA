#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
if [[ $# -ne 1 ]]; then
  printf 'Uso: bash %s diretório-de-capturas\n' "${0##*/}" >&2
  exit 2
fi
browser_tools=$(mktemp -d)
trap 'rm -rf "$browser_tools"' EXIT
npm install --prefix "$browser_tools" --no-audit --no-fund --loglevel error playwright-core@1.58.2 >/dev/null
MONITORIA_VIP_GATE3_PLAYWRIGHT="$browser_tools/node_modules/playwright-core" \
MONITORIA_VIP_GATE3_EVIDENCE="$1" \
bash scripts/validate-vip-mosaic-gate2.sh

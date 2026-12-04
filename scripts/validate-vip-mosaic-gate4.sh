#!/usr/bin/env bash
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
MONITORIA_VIP_GATE4=1 bash scripts/validate-vip-mosaic-gate3.sh "$@"

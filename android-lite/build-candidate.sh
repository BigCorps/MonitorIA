#!/usr/bin/env bash
# Restricted environment only. No distribution or fallback to a temporary key.
set -euo pipefail
set +x
exec python3 -I "$(dirname "$0")/build_lite.py" candidate

#!/usr/bin/env bash
# Disposable laboratory package. This command cannot sign cam.monitoria.lite.
set -euo pipefail
set +x
exec python3 -I "$(dirname "$0")/build_lite.py" lab

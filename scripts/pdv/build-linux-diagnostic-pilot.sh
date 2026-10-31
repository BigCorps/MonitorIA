#!/usr/bin/env bash
# Optional x64 integration package only. Never installs or updates official channels.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
[[ "$(uname -s)/$(uname -m)" = Linux/x86_64 ]] || { echo 'Linux x64 required' >&2; exit 2; }
[[ "$(node --version)" = v22.* ]] || { echo 'Node22 required' >&2; exit 2; }
[[ "$(bun --version)" = 1.3.14 ]] || { echo 'Bun1.3.14 required' >&2; exit 2; }
git diff --quiet HEAD || { echo 'Commit the reviewed package source before release build' >&2; exit 2; }
[[ -z "$(git ls-files --others --exclude-standard -- agent packaging/linux/pdv scripts/pdv test/agent-pdv-linux-*.test.ts)" ]] || { echo 'Unversioned native inputs; commit before release build' >&2; exit 2; }
SOURCE="$(git rev-parse HEAD)"
CACHE="${MONITORIA_PDV_BUILD_CACHE:-$ROOT/dist/pdv-linux-cache}"
OUT="${MONITORIA_PDV_OUTPUT_DIR:-$ROOT/dist/pdv-linux-preview}"
mkdir -p "$CACHE" "$OUT" agent/dist
BASE="${MONITORIA_LINUX_BASE_ARCHIVE:-$CACHE/monitoria-agent-linux-x64-1.0.6.tar.gz}"
if [[ ! -f "$BASE" ]]; then
  curl --fail --location --retry 2 --proto '=https' --tlsv1.2 \
    https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6/monitoria-agent-linux-x64.tar.gz --output "$BASE"
fi
printf '%s  %s\n' 13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e "$BASE" | sha256sum --check
: "${MONITORIA_SYNTHETIC_RTSP_SERVER:?Set the pinned synthetic RTSP test server; no skip in release gate}"
npx tsc --noEmit -p agent/tsconfig.json
# Source shared with Windows is compiled unchanged. Tools are the exact distributed Linux dependencies.
(cd agent && bun build ./src/index-v106-pdv-pilot.ts --compile --no-compile-autoload-dotenv \
  --no-compile-autoload-bunfig --target=bun-linux-x64-baseline --outfile ./dist/monitoria-agent-pdv-linux-x64)
python3 scripts/pdv/package-linux-pilot.py --binary agent/dist/monitoria-agent-pdv-linux-x64 \
  --base-archive "$BASE" --output "$OUT" --source "$SOURCE"
PACKAGE="$OUT/monitoria-agent-pdv-linux-x64-1.0.6-${SOURCE:0:12}"
export LD_LIBRARY_PATH="$PACKAGE/ffmpeg/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export MONITORIA_FFMPEG_PATH="$PACKAGE/ffmpeg/ffmpeg" MONITORIA_FFPROBE_PATH="$PACKAGE/ffmpeg/ffprobe"
export PATH="$PACKAGE/ffmpeg:$PATH"
node --import tsx --test --test-concurrency=2 test/agent-integration-*.test.ts test/agent-pdv-pilot-package.test.ts test/agent-pdv-linux-temporal-parity.test.ts test/agent-pdv-linux-rtsp.test.ts test/agent-pdv-linux-dual-rtsp.test.ts test/agent-linux-multi-zone-capture.test.ts
python3 "$PACKAGE/install.py" --check
(cd "$OUT" && sha256sum --check SHA256SUMS.txt)
printf '\nValidated Linux integration package only. NO installation, publication or activation performed.\n'

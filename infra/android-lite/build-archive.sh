#!/bin/sh
# Build on the reviewed tree with npm ci. No network, credentials or installation.
set -eu
umask 077
cd "$(dirname "$0")/../.."
out=${1:?Informe uma nova pasta absoluta de saída}
case "$out" in /*) ;; *) exit 64 ;; esac
mkdir -m 0700 -- "$out"
node_modules/.bin/esbuild agent/src/index-v106.ts --bundle --platform=node \
  --target=node22.13 --keep-names --format=esm --legal-comments=external \
  --banner:js='import {createRequire as runtimeRequire} from "node:module"; const require=runtimeRequire(import.meta.url);' \
  --outfile="$out/agent.mjs"
python3 -IB - "$out/agent.mjs" <<'PY'
import hashlib, pathlib, sys
sys.path.insert(0, str(pathlib.Path("infra/android-lite").resolve()))
import inference
if hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest() != inference.AGENT_SHA:
    sys.exit("Agent diferente da revisão aprovada para teste")
PY
node --check "$out/agent.mjs"
env -i PATH="$PATH" HOME="$out" node "$out/agent.mjs" self-test
node_modules/.bin/esbuild infra/android-lite/archive-cli.ts --bundle --platform=node \
  --target=node22.13 --format=esm --legal-comments=external \
  --banner:js='import {createRequire as archiveRequire} from "node:module"; const require=archiveRequire(import.meta.url);' \
  --outfile="$out/archive.mjs"
node --check "$out/archive.mjs"
# Separate module. The archive daemon must never start a daily review.
node_modules/.bin/esbuild infra/android-lite/visit-worker.ts --bundle --platform=node \
  --target=node22.13 --format=esm --legal-comments=external \
  --outfile="$out/visit-worker.mjs"
node --check "$out/visit-worker.mjs"
code=0
node "$out/archive.mjs" || code=$?
test "$code" = 64
for f in inference.py preflight_vm.py bind_camera.py gateway.py monitoria-lite@.service relay_rtsp.py; do
  cp "infra/android-lite/$f" "$out/"
done
cp infra/cloud-assisted/cloudctl.py "$out/"
(cd "$out" && sha256sum ./*.py ./*.mjs ./*.service > SHA256SUMS && sha256sum -c SHA256SUMS)

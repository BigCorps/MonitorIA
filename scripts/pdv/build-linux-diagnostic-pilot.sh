#!/usr/bin/env bash
# Build/check the OPTIONAL Linux PDV diagnostic variant. It does not install,
# publish, open ports, modify an Agent, enable backend flags, or touch main.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

test "$(uname -s)" = Linux || { echo 'Build somente Linux' >&2; exit 2; }
command -v node >/dev/null || { echo 'Node 22 ausente' >&2; exit 2; }
command -v bun >/dev/null || { echo 'Bun 1.3.14 ausente' >&2; exit 2; }
node --version
bun --version
npx tsc --noEmit -p agent/tsconfig.json
node --import tsx --test test/agent-pdv-linux-temporal-parity.test.ts test/agent-pdv-pilot-package.test.ts

case "$(uname -m)" in
  x86_64) TARGET=bun-linux-x64-baseline; ARCH=x64 ;;
  aarch64) TARGET=bun-linux-aarch64; ARCH=arm64 ;;
  *) echo 'Arquitetura Linux nao suportada' >&2; exit 2 ;;
esac
mkdir -p agent/dist
(cd agent && bun build ./src/index-v106-pdv-pilot.ts --compile \
  --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --target="$TARGET" --outfile "./dist/monitoria-agent-pdv-linux-$ARCH")
BINARY="$ROOT/agent/dist/monitoria-agent-pdv-linux-$ARCH"
chmod +x "$BINARY"
"$BINARY" self-test
INFO="$("$BINARY" pdv-pilot-info)"
printf '%s\n' "$INFO" | node -e '
let s=""; process.stdin.on("data",b=>s+=b); process.stdin.on("end",()=>{
 const p=JSON.parse(s);
 if(p.variant!=="pdv-diagnostic-pilot"||p.temporalEnabled!==true||p.activityEnabled!==true||
    p.experimentalTimingEnabled!==false||p.diagnosticOnly!==true||p.productionReconciliationReady!==false)
   process.exit(2);
 console.log("PDV Linux diagnostic variant verified; server acceptance NOT verified.");
});'
sha256sum "$BINARY"
printf '\nNENHUMA INSTALACAO OU PUBLICACAO FOI REALIZADA.\n'

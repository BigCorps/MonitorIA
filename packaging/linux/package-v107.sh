#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 4 ]]; then
  echo "Uso: $0 x64|arm64 BASELINE_106.tar.gz MEDIAMTX.tar.gz DIRETORIO_SAIDA" >&2
  exit 2
fi
arch="$1"
baseline="$(realpath "$2")"
mediamtx="$(realpath "$3")"
mkdir -p "$4"
output="$(realpath "$4")"
root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
[[ -z "$(git -C "$root" status --porcelain --untracked-files=all -- agent packaging/linux)" ]] ||
  { echo "Use um checkout limpo das fontes do Agent e do empacotamento." >&2; exit 1; }
source_commit="$(git -C "$root" rev-parse HEAD)"
source_date="$(git -C "$root" show -s --format=%ct "$source_commit")"
bun="${MONITORIA_BUN_EXECUTABLE:-bun}"
[[ "$("$bun" --version)" == "1.3.14" ]]
case "$arch" in
  x64)
    baseline_hash=13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e
    bridge_hash=653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee
    architecture='Advanced Micro Devices X86-64'
    bun_target=bun-linux-x64-baseline
    bun_hash=a8f9ebd1770ddc8e55dab7a68d4ec1ec1eebf374bb97cc65cf2c3cb373fc6791
    ;;
  arm64)
    baseline_hash=d3f2d11fdf54aaef77ee3308ee20514fc60b0dc3e33ece8f78dcafda55efe580
    bridge_hash=6a3aa635fb60ea9b8d566ec306f0a42ff1b6b52a3942bc2baffbe55880d4c3dd
    architecture='AArch64'
    bun_target=bun-linux-aarch64
    bun_hash=37141662ebed915a2ab89313156e455e2a1374395f5f6760d06407f49406f086
    ;;
  *) echo "Arquitetura inválida." >&2; exit 2 ;;
esac
printf '%s  %s\n' "$baseline_hash" "$baseline" "$bridge_hash" "$mediamtx" | sha256sum --check
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
core="$work/core"
compile_runtime=()
if [[ -n "${MONITORIA_BUN_TARGET_EXECUTABLE:-}" ]]; then
  target_runtime="$(realpath "$MONITORIA_BUN_TARGET_EXECUTABLE")"
  printf '%s  %s\n' "$bun_hash" "$target_runtime" | sha256sum --check
  compile_runtime+=("--compile-executable-path=$target_runtime")
fi
(cd "$root/agent" && "$bun" build src/index-v107.ts --compile --target="$bun_target" \
  --no-compile-autoload-dotenv --no-compile-autoload-bunfig "${compile_runtime[@]}" --outfile "$core")
machine="$(LC_ALL=C readelf -h "$core" | awk -F ': *' '/Machine:/ {print $2}')"
[[ "$machine" == "$architecture" ]]
bundle="monitoria-agent-linux-$arch"
tar xf "$baseline" -C "$work"
target="$work/$bundle"
install -m 0755 "$core" "$target/monitoria-agent"
tar xOf "$mediamtx" mediamtx > "$target/mediamtx"
chmod 0755 "$target/mediamtx"
tar xOf "$mediamtx" LICENSE > "$target/MEDIAMTX-LICENSE.txt"
install -m 0755 "$root/packaging/linux/install-v106.sh" "$target/install.sh"
install -m 0644 "$root/packaging/linux/monitoria-agent.service" "$target/monitoria-agent.service"
core_hash="$(sha256sum "$core" | cut -d' ' -f1)"
printf '{"version":"1.0.7","platform":"linux","architecture":"%s","sourceCommit":"%s","coreSha256":"%s","bunVersion":"1.3.14","ffmpegBaselineSha256":"%s","mediaMtxVersion":"1.21.1","mediaMtxArchiveSha256":"%s"}\n' \
  "$arch" "$source_commit" "$core_hash" "$baseline_hash" "$bridge_hash" > "$target/BUILD-MANIFEST.json"

filename="$bundle-1.0.7.tar.gz"
LC_ALL=C tar --format=gnu --sort=name --mtime="@$source_date" --owner=0 --group=0 --numeric-owner -C "$work" -cf - "$bundle" \
  | gzip -n > "$output/$filename"
(cd "$output" && sha256sum "$filename" > "$filename.sha256")

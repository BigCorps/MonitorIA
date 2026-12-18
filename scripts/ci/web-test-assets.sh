#!/usr/bin/env bash
set -euo pipefail

test "$(uname -s)" = Linux
test "$(uname -m)" = x86_64
command -v ffmpeg
command -v ffprobe
docker info >/dev/null

assets="$PWD/.cache/monitoria-web/test-assets"
mkdir -p "$assets"

download_pinned() {
  local url="$1" hash="$2" file="$3"
  if [[ -f "$file" ]] && printf '%s  %s\n' "$hash" "$file" | sha256sum --check --status; then
    printf 'Verified cache hit: %s\n' "${file##*/}"
    return
  fi
  if [[ -e "$file" ]]; then
    printf 'Discarding incompatible cached content: %s\n' "${file##*/}"
  fi
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --retry 2 --connect-timeout 10 --max-time 120 --max-filesize 40000000 \
    --output "$scratch/download" "$url"
  printf '%s  %s\n' "$hash" "$scratch/download" | sha256sum --check --status
  mv "$scratch/download" "$file"
  printf 'Downloaded and verified: %s\n' "${file##*/}"
}

scratch="$(mktemp -d "$assets/.prepare-XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
bridge="$assets/mediamtx-linux-amd64.tar.gz"
model="$assets/yolox_nano.onnx"

download_pinned \
  https://github.com/bluenviron/mediamtx/releases/download/v1.21.1/mediamtx_v1.21.1_linux_amd64.tar.gz \
  653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee "$bridge"
download_pinned \
  https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx \
  c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d "$model"

# Extract only the executable from the verified archive, even on a cache hit.
tar -xOzf "$bridge" mediamtx > "$scratch/mediamtx"
chmod 700 "$scratch/mediamtx"
mv "$scratch/mediamtx" "$assets/mediamtx"

python3 -c 'import cv2, numpy; assert cv2.__version__ == "4.12.0" and numpy.__version__ == "2.2.6"'

{
  printf 'MONITORIA_TEST_DOCKER=true\n'
  printf 'MONITORIA_MEDIAMTX_PATH=%s\n' "$assets/mediamtx"
  printf 'MONITORIA_SYNTHETIC_MEDIAMTX=%s\n' "$assets/mediamtx"
  printf 'PDV_TEST_MODEL_PATH=%s\n' "$model"
} >> "${GITHUB_ENV:?Specify the environment output path}"

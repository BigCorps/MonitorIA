#!/usr/bin/env bash
set -euo pipefail
umask 077
# Run from the isolated kit directory, no root, same existing pinned dependencies; no service installation.
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
NODE=${MONITORIA_NODE:-$(command -v node || true)}
[[ -x "$NODE" && "$NODE" = /* && $(id -u) -ne 0 ]] || { echo GALLERY_NODE_OR_USER_UNAVAILABLE; exit 1; }
[[ $("$NODE" --version) == v22.* ]] || { echo GALLERY_NODE_22_REQUIRED; exit 1; }
export PATH="$(dirname -- "$NODE"):/usr/local/bin:/usr/bin:/bin"
export NODE_OPTIONS= LANG=C
ulimit -c 0
[[ ${1:-} == --production-once && $# == 1 ]] || { echo GALLERY_EXPLICIT_MODE_REQUIRED; exit 1; }
[[ -f "$PWD/production-worker.cjs" ]] || { echo GALLERY_BUNDLE_UNAVAILABLE; exit 1; }
exec 9>"$PWD/.production-gallery.lock"
flock -n 9 || { echo GALLERY_ALREADY_RUNNING; exit 0; }
args=(--production-once)
# No plaintext media on persistent disk. The canonical decoder must execute
# within the same private, executable tmpfs directory as its temporary frames.
[[ $(awk '/^MemAvailable:/ {print $2}' /proc/meminfo) -ge 1048576 ]] || { echo GALLERY_INSUFFICIENT_MEMORY; exit 1; }
root=""
for base in "/run/user/$(id -u)" /dev/shm; do
  [[ -d "$base" ]] || continue
  [[ $(findmnt -n -o FSTYPE -T "$base") == tmpfs ]] || continue
  [[ $(df -PB1 "$base" | awk 'END {print $4}') -ge 268435456 ]] || continue
  candidate=$(mktemp -d "$base/monitoria-2d-gallery.XXXXXXXX") || continue
  if cp /bin/true "$candidate/.exec-check" && chmod 700 "$candidate/.exec-check" && "$candidate/.exec-check" 2>/dev/null; then
    rm -f "$candidate/.exec-check"; root=$candidate; break
  fi
  rm -rf -- "$candidate"
done
[[ -n "$root" ]] || { echo GALLERY_PRIVATE_EXEC_TMPFS_UNAVAILABLE; exit 1; }
cleanup(){ rm -rf -- "$root"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# A cgroup is mandatory. If user-session CPU/memory controls are unavailable,
# stop before invoking the worker rather than fall back to unrestricted mode.
export TMPDIR="$root"
unit="monitoria-2d-gallery-$(basename "$root" | tr . -)"
systemd-run --user --scope --quiet --unit="$unit" -p CPUQuota=100% -p MemoryMax=512M -p MemorySwapMax=0 -p TasksMax=48 -p RuntimeMaxSec=150s \
  -- nice -n 15 env -i PATH=/usr/bin:/bin HOME="$HOME" LANG=C TMPDIR="$TMPDIR" UV_THREADPOOL_SIZE=2 "$NODE" --max-old-space-size=128 "$PWD/production-worker.cjs" "${args[@]}"

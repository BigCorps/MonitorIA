#!/usr/bin/env bash
# Run ONLY on the separately authorized new VPS. Does not connect over SSH.
set -euo pipefail
umask 077
[[ $(id -u) == 0 && $(hostname) == vm-monitoria-cloud-01.vps.datavirtua.com.br ]] || { echo 'New authorized VPS required.' >&2; exit 1; }
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 22.04 ]] || { echo 'Ubuntu 22.04 required.' >&2; exit 1; }
[[ $(uname -m) == x86_64 ]] || { echo 'Approved x64 artifacts required.' >&2; exit 1; }
# Refuse to replace an existing host firewall configuration without review.
for owner in nftables.service ufw.service; do
  if systemctl is-active --quiet "$owner"; then echo 'Existing firewall owner requires operator review.' >&2;exit 1;fi
done
# No Agent installer, native build, package download token or camera credentials.
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  ca-certificates openssh-server sudo python3 iproute2 nftables e2fsprogs util-linux \
  libstdc++6 libgcc-s1 libc6 zlib1g libssl3 libgomp1
for owner in nftables.service ufw.service; do
  if systemctl is-active --quiet "$owner"; then echo 'Inspect package-started firewall before proceeding.' >&2;exit 1;fi
done
# Dedicated new VPS: cloud firewall is the sole owner. Masking an inactive
# distro loader prevents its flush ruleset from removing tenant protections at boot.
systemctl mask nftables.service ufw.service
install -d -m 0700 /etc/monitoria-cloud /var/lib/monitoria-cloud-volumes /var/lib/monitoria-cloud-health
install -d -m 0755 /usr/local/lib/monitoria-cloud /opt/monitoria-cloud
TASK_SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
install -m 0700 "$TASK_SOURCE/cloudctl.py" /usr/local/lib/monitoria-cloud/cloudctl.py
install -m 0700 "$TASK_SOURCE/runtime-ipc.py" /usr/local/lib/monitoria-cloud/runtime-ipc.py
install -m 0700 "$TASK_SOURCE/write-source.py" /usr/local/lib/monitoria-cloud/write-source.py
# Bounded host journal (never camera/relay stdout). No ports are opened here.
install -d -m 0755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/80-monitoria-cloud.conf <<'CONF'
[Journal]
SystemMaxUse=128M
RuntimeMaxUse=64M
MaxRetentionSec=7day
CONF
systemctl restart systemd-journald
printf '%s\n' 'Dependencies prepared. SSH hardening, artifacts, render/apply and activation are separate manual gates.'

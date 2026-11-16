#!/usr/bin/env bash
# Run ONLY on the separately authorized new VPS. Does not connect over SSH.
set -euo pipefail
umask 077
# Package setup also requires a second key login AND provider-console fallback.
[[ ${1:-} == --confirmed-provider-console && ${2:-} == --confirmed-second-key-login ]] || { echo 'Confirm provider console and second SSH key session first.' >&2;exit 1; }
[[ ${SUDO_USER:-} =~ ^[a-z][a-z0-9_]{2,25}$ && ${SUDO_USER:-} != root && -n ${SSH_CONNECTION:-} ]] || exit 1
[[ -s /home/$SUDO_USER/.ssh/authorized_keys ]] || exit 1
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
# Masking occurs only at firewall activation after a fresh post-hardening login.
install -d -m 0700 /etc/monitoria-cloud /var/lib/monitoria-cloud-volumes /var/lib/monitoria-cloud-health
install -d -m 0755 /usr/local/lib/monitoria-cloud /opt/monitoria-cloud
TASK_SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
install -m 0700 "$TASK_SOURCE/cloudctl.py" /usr/local/lib/monitoria-cloud/cloudctl.py
install -m 0700 "$TASK_SOURCE/runtime-ipc.py" /usr/local/lib/monitoria-cloud/runtime-ipc.py
install -m 0700 "$TASK_SOURCE/write-source.py" /usr/local/lib/monitoria-cloud/write-source.py
install -m 0700 "$TASK_SOURCE/rtmp-push-preflight.py" /usr/local/lib/monitoria-cloud/rtmp-push-preflight.py
# This Python script contains no credentials. The remote gate runs as its own
# unprivileged systemd user, so the code must be readable/executable by it.
# The private gate state remains 0600 under /var/lib/monitoria-cloud-gates.
install -o root -g root -m 0755 "$TASK_SOURCE/remote-rtmp-gate.py" /usr/local/lib/monitoria-cloud/remote-rtmp-gate.py
install -m 0700 "$TASK_SOURCE/remote-rtmp-controller.py" /usr/local/lib/monitoria-cloud/remote-rtmp-controller.py
install -m 0700 "$TASK_SOURCE/verify-installation.py" /usr/local/lib/monitoria-cloud/verify-installation.py
# Bounded host journal (never camera/relay stdout). No ports are opened here.
install -d -m 0755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/80-monitoria-cloud.conf <<'CONF'
[Journal]
SystemMaxUse=128M
RuntimeMaxUse=64M
MaxRetentionSec=7day
CONF
systemctl restart systemd-journald
python3 - <<'PYCODE'
import json,os
connection=os.environ['SSH_CONNECTION'].split();assert len(connection)==4 and connection[3]=='22'
path='/etc/monitoria-cloud/access-confirmed.json'
with open(path,'w') as f:json.dump({'admin':os.environ['SUDO_USER'],'sshConnection':connection,'providerConsoleConfirmed':True},f)
os.chmod(path,0o600)
PYCODE
printf '%s\n' 'Dependencies prepared. SSH hardening, artifacts, render/apply and activation are separate manual gates.'

#!/usr/bin/env bash
# Two phases avoid locking out SSH: prepare-key, then harden after a separate login.
set -euo pipefail
umask 077
[[ $(id -u) == 0 && $(hostname) == vm-monitoria-cloud-01.vps.datavirtua.com.br ]] || exit 1
ACTION=${1:-}
ADMIN=${2:-}
[[ $ADMIN =~ ^[a-z][a-z0-9_]{2,25}$ && $ADMIN != root ]] || { echo 'Named non-root administrator required.' >&2; exit 1; }
case "$ACTION" in
  prepare-key)
    KEY=${3:-}
    [[ -f $KEY && ! -L $KEY ]] || exit 1
    # A single public Ed25519 key; never ask for root or private-key passwords.
    python3 - "$KEY" <<'PY'
import base64,sys
parts=open(sys.argv[1]).read().strip().split()
assert len(parts) in (2,3) and parts[0]=='ssh-ed25519'
data=base64.b64decode(parts[1],validate=True)
assert len(data)==51
PY
    id "$ADMIN" >/dev/null 2>&1 || useradd -m -s /bin/bash "$ADMIN"
    [[ ! -L /home/$ADMIN && ! -L /home/$ADMIN/.ssh ]] || exit 1
    [[ $(getent passwd "$ADMIN" | cut -d: -f6) == /home/$ADMIN ]] || exit 1
    usermod -aG sudo "$ADMIN"
    install -d -o "$ADMIN" -g "$ADMIN" -m 0700 "/home/$ADMIN/.ssh"
    AUTH="/home/$ADMIN/.ssh/authorized_keys"
    [[ ! -L $AUTH ]] || exit 1
    touch "$AUTH"
    grep -Fxf "$KEY" "$AUTH" >/dev/null || cat "$KEY" >> "$AUTH"
    chown "$ADMIN:$ADMIN" "$AUTH";chmod 0600 "$AUTH"
    # Named key-authenticated administrator; sudo is restricted by possession of
    # this operator account. No password provisioning through scripts/chat.
    printf '%s ALL=(ALL:ALL) NOPASSWD: ALL\n' "$ADMIN" > /etc/sudoers.d/80-monitoria-cloud
    chmod 0440 /etc/sudoers.d/80-monitoria-cloud
    visudo -cf /etc/sudoers.d/80-monitoria-cloud >/dev/null
    echo 'Open a SECOND SSH session as the named admin and verify sudo before harden.'
    ;;
  harden)
    [[ ${3:-} == --confirmed-second-key-login && -s /home/$ADMIN/.ssh/authorized_keys && -f /etc/sudoers.d/80-monitoria-cloud ]] || exit 1
    python3 - <<'PYCODE'
import ipaddress,json,os
inventory=json.load(open('/etc/monitoria-cloud/inventory.json'))
connection=os.environ.get('SSH_CONNECTION','').split()
assert len(connection)==4 and ipaddress.ip_address(connection[0]) in ipaddress.ip_network(inventory['sshCidr']) and connection[3]=='22'
PYCODE
    install -d -m 0755 /etc/ssh/sshd_config.d
    DROP=/etc/ssh/sshd_config.d/00-monitoria-cloud.conf
    [[ ! -e $DROP ]] || cp -a "$DROP" "$DROP.previous"
    cat > "$DROP" <<CONF
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers $ADMIN
MaxAuthTries 3
X11Forwarding no
AllowTcpForwarding no
PermitTunnel no
CONF
    if ! /usr/sbin/sshd -t; then
      if [[ -f $DROP.previous ]];then mv "$DROP.previous" "$DROP";else rm "$DROP";fi
      exit 1
    fi
    # Effective settings must survive Ubuntu Include/Match precedence.
    /usr/sbin/sshd -T | python3 -c 'import sys; s=sys.stdin.read(); assert "passwordauthentication no" in s and "permitrootlogin no" in s'
    systemctl reload ssh
    install -d -m 0700 /etc/monitoria-cloud
    python3 - <<'PYCODE'
import json,os
path='/etc/monitoria-cloud/host-secured'
with open(path,'w') as stream: json.dump({'sshCidr':json.load(open('/etc/monitoria-cloud/inventory.json'))['sshCidr']},stream)
os.chmod(path,0o600)
PYCODE
    echo 'SSH key-only configured. Keep provider console and the current session available for rollback.'
    ;;
  *) echo 'Usage: secure-host.sh prepare-key ADMIN PUBLIC_KEY_FILE | harden ADMIN --confirmed-second-key-login' >&2;exit 2;;
esac

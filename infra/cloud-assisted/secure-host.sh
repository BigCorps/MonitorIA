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
    [[ ${3:-} == --confirmed-second-key-login && ${4:-} == --confirmed-provider-console && ${SUDO_USER:-} == "$ADMIN" && -s /home/$ADMIN/.ssh/authorized_keys && -f /etc/sudoers.d/80-monitoria-cloud ]] || exit 1
    python3 - <<'PYCODE'
import ipaddress,json,os
inventory=json.load(open('/etc/monitoria-cloud/inventory.json'))
access=json.load(open('/etc/monitoria-cloud/access-confirmed.json'))
assert access['admin']==os.environ['SUDO_USER'] and access['providerConsoleConfirmed'] is True
connection=os.environ.get('SSH_CONNECTION','').split()
assert len(connection)==4 and ipaddress.ip_address(connection[0]) in ipaddress.ip_network(inventory['sshCidr']) and connection[3]=='22'
PYCODE
    # A prior firewall approval cannot authorize this new hardening attempt.
    python3 -c 'from pathlib import Path;Path("/etc/monitoria-cloud/firewall-approved").unlink(missing_ok=True)'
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
    # Check Match precedence for BOTH the named operator and root. Restore the
    # previous file if effective policy disagrees, before any reload/next boot.
    if ! python3 - "$ADMIN" <<'PYCODE'
import os,subprocess,sys
address=os.environ['SSH_CONNECTION'].split()[0]
for user in [sys.argv[1],'root']:
 text=subprocess.check_output(['/usr/sbin/sshd','-T','-C',f'user={user},addr={address},host='+os.uname().nodename],text=True)
 settings=dict(line.split(' ',1) for line in text.splitlines() if ' ' in line)
 assert settings['passwordauthentication']=='no' and settings['kbdinteractiveauthentication']=='no'
 assert settings['permitrootlogin']=='no' and settings['pubkeyauthentication']=='yes'
 assert settings['allowtcpforwarding']=='no' and settings['allowusers']==sys.argv[1]
PYCODE
    then
      if [[ -f $DROP.previous ]];then mv "$DROP.previous" "$DROP";else python3 -c 'from pathlib import Path;Path("/etc/ssh/sshd_config.d/00-monitoria-cloud.conf").unlink()';fi
      exit 1
    fi
    systemctl reload ssh
    install -d -m 0700 /etc/monitoria-cloud
    python3 - <<'PYCODE'
import json,os
path='/etc/monitoria-cloud/host-secured'
with open(path,'w') as stream: json.dump({'hardenId':__import__('uuid').uuid4().hex,'sshCidr':json.load(open('/etc/monitoria-cloud/inventory.json'))['sshCidr'],'admin':os.environ['SUDO_USER'],'sshConnection':os.environ['SSH_CONNECTION'].split()},stream)
os.chmod(path,0o600)
PYCODE
    echo 'SSH key-only configured. Keep provider console and the current session available for rollback.'
    ;;
  confirm-firewall)
    [[ ${3:-} == --confirmed-provider-console && ${SUDO_USER:-} == "$ADMIN" ]] || exit 1
    python3 - <<'PYCODE'
import ipaddress,json,os
from pathlib import Path
root=Path('/etc/monitoria-cloud');secured=json.loads((root/'host-secured').read_text());spec=json.loads((root/'inventory.json').read_text())
connection=os.environ.get('SSH_CONNECTION','').split()
assert len(connection)==4 and connection[3]=='22' and connection!=secured['sshConnection']
assert os.environ['SUDO_USER']==secured['admin'] and secured['sshCidr']==spec['sshCidr']
assert ipaddress.ip_address(connection[0]) in ipaddress.ip_network(spec['sshCidr'])
path=root/'firewall-approved';path.write_text(json.dumps({'hardenId':secured['hardenId'],'admin':secured['admin'],'sshCidr':spec['sshCidr'],'postHardenKeyLogin':True}));path.chmod(0o600)
PYCODE
    echo 'Fresh post-hardening key login confirmed. Firewall activation may now be reviewed.'
    ;;
  *) echo 'Usage: secure-host.sh prepare-key ADMIN PUBLIC_KEY_FILE | harden ADMIN --confirmed-second-key-login --confirmed-provider-console | confirm-firewall ADMIN --confirmed-provider-console' >&2;exit 2;;
esac

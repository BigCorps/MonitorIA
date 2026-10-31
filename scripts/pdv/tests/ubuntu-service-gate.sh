#!/usr/bin/env bash
# DESTRUCTIVE ONLY to a pristine disposable Ubuntu test machine. Never run on a customer/Cloud VM.
set -euo pipefail
[[ ${MONITORIA_DISPOSABLE_SERVICE_TEST:-} = 1 && -f /run/monitoria-disposable-ci ]] || exit 2
[[ $(id -u) = 0 && -d /run/systemd/system ]] || exit 2
[[ ! -e /opt/monitoria && ! -e /var/lib/monitoria && ! -e /etc/systemd/system/monitoria-agent.service ]] || { echo 'Refusing non-pristine machine'; exit 2; }
PACKAGE="$(realpath "$1")"; BASE="$(realpath "$2")"; TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
printf '%s  %s\n' 13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e "$BASE" | sha256sum --check
python3 - "$BASE" "$TMP" <<'PY'
import tarfile,sys
with tarfile.open(sys.argv[1]) as t:t.extractall(sys.argv[2],filter='data')
PY
bash "$TMP/monitoria-agent-linux-x64/install.sh" </dev/null
printf synthetic-identity > /var/lib/monitoria/upgrade-identity.synthetic
printf synthetic-durable-queue > /var/lib/monitoria/upgrade-queue.synthetic
chmod 600 /var/lib/monitoria/upgrade-*.synthetic
sha256sum /var/lib/monitoria/upgrade-*.synthetic > "$TMP/state.sha256"
python3 "$PACKAGE/install.py" --check
python3 "$PACKAGE/install.py" --upgrade --acknowledge-pilot
runuser -u monitoria -- /opt/monitoria/monitoria-agent pdv-pilot-readiness > "$TMP/readiness.json" || [[ $? = 2 ]]
python3 - "$TMP/readiness.json" <<'PY'
import json,sys
v=json.load(open(sys.argv[1]));assert v['serviceVariantConfirmed'] and not v['productionReconciliationReady'] and not v['endToEndReady']
PY
systemctl restart monitoria-agent.service
sleep 2
systemctl is-active --quiet monitoria-agent.service
sha256sum --check "$TMP/state.sha256"
systemctl stop monitoria-agent.service
python3 "$PACKAGE/install.py" --rollback --acknowledge-pilot
sha256sum --check "$TMP/state.sha256"
printf '%s  %s\n' 71feb1305751bb6e6e296ef6ca583aaa49f31f6ff3ffd79a59fdb861718eb957 /opt/monitoria/monitoria-agent | sha256sum --check
# Deliberate service failure exercises real systemd automatic recovery, never changes deliverable.
cp -a "$PACKAGE" "$TMP/bad-pilot"
python3 - "$TMP/bad-pilot" <<'PY'
import pathlib,sys,json,hashlib
p=pathlib.Path(sys.argv[1]);u=p/'monitoria-agent.service';u.write_text(u.read_text().replace('ExecStart=/opt/monitoria/monitoria-agent service','ExecStart=/usr/bin/false'))
m=json.loads((p/'pilot-manifest.json').read_text());m['files'][u.name]['sha256']=hashlib.sha256(u.read_bytes()).hexdigest();(p/'pilot-manifest.json').write_text(json.dumps(m))
PY
if python3 "$TMP/bad-pilot/install.py" --upgrade --acknowledge-pilot; then echo 'Fault injection unexpectedly succeeded'; exit 1; fi
systemctl is-active --quiet monitoria-agent.service
printf '%s  %s\n' 71feb1305751bb6e6e296ef6ca583aaa49f31f6ff3ffd79a59fdb861718eb957 /opt/monitoria/monitoria-agent | sha256sum --check
sha256sum --check "$TMP/state.sha256"
echo 'Ubuntu systemd upgrade/restart/explicit rollback/failed-start recovery PASS; no real pairing, camera or production used.'

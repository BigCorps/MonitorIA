#!/usr/bin/env bash
# Read-only. Safe BEFORE bootstrap/hardening; never prints config/keys/process argv.
set -eu
command -v python3 >/dev/null || { hostname;uname -sm;echo 'python3 missing; provider review required';exit 1; }
python3 - <<'PY'
import json,os,shutil,socket,subprocess
from pathlib import Path
def run(args):
 try:
  p=subprocess.run(args,capture_output=True,text=True,timeout=8);return p.returncode,p.stdout
 except (OSError,subprocess.TimeoutExpired):return 127,''
release={}
for line in Path('/etc/os-release').read_text().splitlines():
 if '=' in line:k,v=line.split('=',1);release[k]=v.strip('"')
mem={k:int(v.split()[0])*1024 for k,v in (line.split(':',1) for line in Path('/proc/meminfo').read_text().splitlines())}
listeners=[]
for line in run(['ss','-H','-lntu'])[1].splitlines():
 cols=line.split()
 if len(cols)>4:
  addr=cols[4]
  try:port=int(addr.rsplit(':',1)[1])
  except ValueError:continue
  listeners.append({'protocol':cols[0],'port':port,'scope':'loopback' if '127.' in addr or '[::1]' in addr else 'other'})
services={}
for unit in ['ssh','ufw','nftables','docker','monitoria-agent','mediamtx','monitoria-cloud-firewall']:
 code,out=run(['systemctl','is-active',unit]);services[unit]=out.strip() or 'unknown'
code,out=run(['nft','-j','list','ruleset']);tables=None
if code==0:
 try:tables=sum('table' in x for x in json.loads(out).get('nftables',[]))
 except ValueError:pass
connection=os.environ.get('SSH_CONNECTION','').split()
r={'schema':'monitoria-cloud-diagnosis.v1','hostname':socket.gethostname(),'os':release.get('ID'),'version':release.get('VERSION_ID'),'architecture':os.uname().machine,'cpu':os.cpu_count(),'ramGiB':round(mem['MemTotal']/1024**3,2),'diskFreeGiB':round(shutil.disk_usage('/var/lib').free/1024**3,2),'targetIpv4Present':'45.231.133.85' in run(['ip','-4','addr','show'])[1],'listeners':listeners,'services':services,'firewallTableCount':tables,'effectiveUid':os.geteuid(),'sshPort':connection[3] if len(connection)==4 else None,'existingCloudInventory':Path('/etc/monitoria-cloud/inventory.json').exists(),'existingAgentState':Path('/var/lib/monitoria').exists()}
r['targetMatches']=r['hostname']=='vm-monitoria-cloud-01.vps.datavirtua.com.br' and r['os']=='ubuntu' and r['version']=='22.04' and r['architecture']=='x86_64' and r['targetIpv4Present']
print(json.dumps(r,sort_keys=True,indent=2))
PY

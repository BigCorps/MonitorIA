#!/usr/bin/env python3
"""Read-only local verification, including TLS to approved pinned backend IPs only."""
import argparse,importlib.util,json,os,subprocess,sys
from pathlib import Path
from cloudctl import ROOT,checked_uuid,local_root,linux_user,validate
CHECK=r'''
import json,socket,ssl,sys
from pathlib import Path
row=json.load(sys.stdin);state=Path(sys.argv[1]);output={'tls':[],'ipc':False}
for backend in row['backend']:
 ok=False
 for address in backend['addresses']:
  try:
   with socket.create_connection((address,443),timeout=5) as raw:
    with ssl.create_default_context().wrap_socket(raw,server_hostname=backend['host']):ok=True
   break
  except (OSError,ssl.SSLError):pass
 output['tls'].append({'host':backend['host'],'ok':ok})
try:
 endpoint=json.loads((state/'ipc.json').read_text());assert endpoint['host']=='127.0.0.1' and endpoint['transport']=='tcp'
 results={}
 for command in ['status','queue.stats','camera.list']:
  with socket.create_connection(('127.0.0.1',int(endpoint['port'])),timeout=5) as sock:
   sock.sendall((json.dumps({'protocol':1,'id':'verify','token':endpoint['token'],'command':command})+'\n').encode());buf=b''
   while b'\n' not in buf:
    part=sock.recv(65536)
    if not part or len(buf)+len(part)>1048576:raise ValueError()
    buf+=part
  response=json.loads(buf.split(b'\n')[0]);assert response.get('ok') is True;results[command]=response.get('data',{})
 status=results['status'];output['ipc']=True
 output['status']={k:status.get(k) for k in ['version','paired','unauthorized','tokenState','camerasKnown','camerasConfiguredLocal','camerasRunning','lastSyncAt','lastHeartbeatAt']}
 output['queue']={k:v for k,v in results['queue.stats'].items() if isinstance(v,(int,float,bool))}
 output['cameras']=[{k:c.get(k) for k in ['id','plan','monitoringEnabled','rtspConfigured','running']} for c in results['camera.list'].get('cameras',[])]
except (OSError,ValueError,AssertionError,KeyError):pass
print(json.dumps(output))
'''
def main(identity):
 local_root();checked_uuid(identity);spec=validate(json.loads((ROOT/'inventory.json').read_text()));row=next(r for r in spec['installations'] if r['installationId']==identity)
 state='/var/lib/monitoria-cloud/'+identity
 result=subprocess.run(['ip','netns','exec','mc-'+identity,'runuser','-u',linux_user(identity),'--','python3','-c',CHECK,state+'/state'],input=json.dumps(row).encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=75)
 if result.returncode:raise ValueError('verification_unavailable')
 report=json.loads(result.stdout);report['installationId']=identity;report['persistentMount']=os.path.ismount(state)
 report['isolatedFirewall']=subprocess.run(['ip','netns','exec','mc-'+identity,'nft','list','table','inet','monitoria_tenant'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
 report['diskFreeBytes']=__import__('shutil').disk_usage(state).free if report['persistentMount'] else None
 print(json.dumps(report,sort_keys=True,indent=2))
 if not report['ipc'] or not report['persistentMount'] or not report['isolatedFirewall'] or not all(x['ok'] for x in report['tls']):raise ValueError('verification_failed')
if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__);group=p.add_mutually_exclusive_group(required=True);group.add_argument('--installation');group.add_argument('--all',action='store_true');args=p.parse_args()
 try:
  if args.all:
   local_root();spec=validate(json.loads((ROOT/'inventory.json').read_text()));reports=[];ok=True
   for row in spec['installations']:
    try:
     child=subprocess.run([sys.executable,__file__,'--installation',row['installationId']],capture_output=True,text=True,timeout=80)
     reports.append(json.loads(child.stdout));ok=ok and child.returncode==0
    except (ValueError,subprocess.TimeoutExpired):reports.append({'installationId':row['installationId'],'verificationAvailable':False});ok=False
   from cloudctl import atomic
   atomic('/var/lib/monitoria-cloud-health/connectivity.json',json.dumps({'checkedAt':__import__('datetime').datetime.now(__import__('datetime').timezone.utc).isoformat(),'healthy':ok,'installations':reports},sort_keys=True)+'\n')
   if not ok:raise ValueError('verification_failed')
  else:main(args.installation)
 except (ValueError,OSError,KeyError,StopIteration,subprocess.TimeoutExpired):print('Verification failed; inspect sanitized status and approved egress. No secrets printed.',file=sys.stderr);sys.exit(1)

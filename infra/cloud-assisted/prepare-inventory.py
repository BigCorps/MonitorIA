#!/usr/bin/env python3
"""Local-only guided manifest. No camera credentials, sockets to cameras or API writes."""
import ipaddress,json,os,socket,sys,uuid
from pathlib import Path
from cloudctl import ROOT,atomic,checked_uuid,local_root,public_v4,validate
DEFAULT_BACKENDS=['monitoria.cam','www.monitoria.cam','xwejfayeackbrilipgrj.supabase.co']
def main():
 local_root()
 if not sys.stdin.isatty():raise ValueError('interactive_terminal_required')
 destination=Path('/root/cloud-inventory.json')
 previous=destination if destination.exists() else ROOT/'inventory.json'
 if previous.exists():spec=validate(json.loads(previous.read_text()))
 else:
  origin=os.environ.get('SSH_CONNECTION','').split();assert len(origin)==4
  spec={'sshCidr':str(ipaddress.ip_network(origin[0]+'/32')),'installations':[]}
 identity=checked_uuid(input('installationId returned by prepare: ').strip());organization=checked_uuid(input('organizationId verified in operator queue: ').strip())
 if any(r['installationId']==identity for r in spec['installations']):raise ValueError('already_present_use_existing_manifest')
 protocol=input('Qualified transport (rtsp/rtmp/rtmp_push/rtmp_push_remote): ').strip()
 if protocol=='rtmp_push_remote':
  address='pending'
  print('Remote enrollment: public source IP will be learned from a verified publication.')
 else:
  address=public_v4(input('Approved public IPv4 source (no camera credentials): ').strip())
 used={r['networkSlot'] for r in spec['installations']};slot=next(n for n in range(1,201) if n not in used)
 if protocol in ('rtmp_push','rtmp_push_remote'):
  port=20000+slot
  print('Dedicated public RTMP receiving port:',port,'(no listener yet)')
 else:
  port=int(input('Approved remote camera port (554/8554 for RTSP; 1935 for RTMP pull): ').strip())
 hosts=DEFAULT_BACKENDS+input('Additional VERIFIED backend HTTPS hostnames, comma-separated or blank: ').strip().split(',')
 backends=[]
 for host in dict.fromkeys(h.strip().lower() for h in hosts if h.strip()):
  ips=sorted({public_v4(a[4][0]) for a in socket.getaddrinfo(host,443,family=socket.AF_INET,type=socket.SOCK_STREAM)})
  backends.append({'host':host,'addresses':ips})
 spec['installations'].append({'installationId':identity,'organizationId':organization,'networkSlot':slot,'storageGiB':4,'backend':backends,'sources':[{'sourceId':str(uuid.uuid4()),'protocol':protocol,'address':address,'port':port}]})
 validate(spec);atomic(destination,json.dumps(spec,indent=2,sort_keys=True)+'\n')
 print('Manifest prepared at /root/cloud-inventory.json. Review before render/apply; no service changed.')
if __name__=='__main__':
 try:main()
 except (ValueError,KeyError,OSError,AssertionError,StopIteration):print('Manifest rejected. Verify approved UUIDs, public addresses, protocols and capacity; no runtime activated.',file=sys.stderr);sys.exit(1)

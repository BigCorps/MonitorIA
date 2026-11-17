#!/usr/bin/env python3
"""Controlled local IPC for unmodified Agent. No generic LAN discovery or passwords in argv."""
import argparse,getpass,json,subprocess,sys
from cloudctl import ROOT,checked_uuid,local_root,linux_user,validate
# Runs as the installation user IN its namespace; receives payload on stdin.
CHILD=r'''
import json,socket,sys,uuid
from pathlib import Path
state=Path(sys.argv[1]);request=json.load(sys.stdin)
endpoint=json.loads((state/'ipc.json').read_text())
assert endpoint['transport']=='tcp' and endpoint['host']=='127.0.0.1'
identity=str(uuid.uuid4())
with socket.create_connection(('127.0.0.1',int(endpoint['port'])),timeout=120) as sock:
    sock.sendall((json.dumps({'protocol':1,'id':identity,'token':endpoint['token'],**request})+'\n').encode())
    content=b''
    while b'\n' not in content:
        chunk=sock.recv(65536)
        if not chunk or len(content)+len(chunk)>1048576: raise ValueError('ipc_limit')
        content+=chunk
response=json.loads(content.split(b'\n')[0]);assert response.get('id')==identity
if response.get('ok') is not True:
    code=response.get('code')
    if code not in ('unauthorized','bad_request','unknown_command','not_paired','internal','busy'):
        code='internal'
    print(json.dumps({'ok':False,'errorCode':code}))
    sys.exit(0)
result=response.get('data',{})
output={'ok':True}
for key in ['found','connected','alreadyConnected','configuredTotal']:
    if type(result.get(key)) is int and 0<=result[key]<=1000:
        output[key]=result[key]
for key in ['agentId','cameraId']:
    try: output[key]=str(uuid.UUID(result[key]))
    except (KeyError,ValueError,TypeError): pass
output['connectedCameraIds']=[str(uuid.UUID(x)) for x in result.get('connectedCameraIds',[])]
print(json.dumps(output))
'''
def main(identity,action):
    local_root();checked_uuid(identity)
    inventory=validate(json.loads((ROOT/'inventory.json').read_text()))
    row=next(r for r in inventory['installations'] if r['installationId']==identity)
    if action=='pair':
        if not sys.stdin.isatty():raise ValueError('interactive_local_terminal_required')
        requests=[{'command':'pair','payload':{'code':getpass.getpass('One-time pairing code (hidden): '),'apiBaseUrl':'https://monitoria.cam','agentName':'MonitorIA cloud '+identity}}]
    else:
        source=row['sources'][0]
        if source.get('ingestMode') in ('push_rtmp','push_rtmp_link'):
            # Same approach as Dreams Foods: Agent 1.0.6 gets the native
            # path of the Mibo publisher through private local RTSP.
            import re
            paths=json.loads((ROOT/identity/'relay.json').read_text())['paths']
            selected=[path for path,settings in paths.items() if settings.get('source')=='publisher']
            if len(selected)!=1 or not re.fullmatch(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+){1,3}',selected[0]):
                raise ValueError('invalid_local_publisher_path')
            requests=[{'command':'discovery.configure','payload':{
                'username':'bridge','password':'','manualRtspUrl':'rtsp://10.253.0.1:8554/'+selected[0],'channels':[1]}}]
        else:
            requests=[{'command':'discovery.configure','payload':{
                'username':'bridge','password':'','hosts':['10.253.0.1'],'channels':[1]}}]
    for request in requests:
        result=subprocess.run(['ip','netns','exec','mc-'+identity,'runuser','-u',linux_user(identity),'--','python3','-c',CHILD,'/var/lib/monitoria-cloud/'+identity+'/state'],input=json.dumps(request).encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        if result.returncode:raise ValueError('local_agent_not_ready')
        # Child only emits an explicit UUID/status allowlist, never raw IPC data.
        sanitized=result.stdout.decode().strip()
        print(sanitized)
        if not json.loads(sanitized).get('ok'):sys.exit(1)
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('action',choices=['pair','discover']);parser.add_argument('--installation',required=True);args=parser.parse_args()
    try:main(args.installation,args.action)
    except (ValueError,OSError,KeyError,StopIteration):print('Local operation failed; verify pairing, isolated relay and approved backend hosts. No credentials logged.',file=sys.stderr);sys.exit(1)

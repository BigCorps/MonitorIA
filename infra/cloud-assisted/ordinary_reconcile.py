"""Root-only auto enrollment using the existing signed VM provisioner.

The manifest is separate from existing static stations and keys. No restarts,
capture changes, fiscal routing, or secret upload. Initial setup is explicit.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import tempfile
import time
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler
from uuid import UUID

DATA=Path('/var/lib/monitoria-ordinary')
CONF=Path('/etc/monitoria-ordinary/station.json')
DETECTOR=Path('/etc/monitoria-ordinary-auto/detector.json')
CLOUD=Path('/var/lib/monitoria-cloud')
RUNTIME='cloud-ordinary-976ec26b'
PATH='/api/internal/cloud-provisioner/ordinary'
GOAL='Prevenção de perdas — trajetória de clientes'


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None


def read_root(path, mode=0o600, default=None):
    try:
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError:
        if default is not None: return default
        raise
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        if st.st_uid!=0 or not stat.S_ISREG(st.st_mode) or stat.S_IMODE(st.st_mode)!=mode:
            raise ValueError('unsafe_auto_file')
        raw=f.read(128*1024+1)
    if len(raw)>128*1024: raise ValueError('oversized_auto_file')
    return json.loads(raw)


def atomic(path,value,mode=0o600,gid=0):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        tmp=Path(f.name)
        try:
            os.fchown(f.fileno(),0,gid)
            os.fchmod(f.fileno(),mode)
            f.write(json.dumps(value,separators=(',',':')).encode())
            f.flush(); os.fsync(f.fileno())
            os.replace(tmp,path)
        finally:
            tmp.unlink(missing_ok=True)


def uuid(value):
    return isinstance(value,str) and str(UUID(value))==value


def scope(raw):
    if set(raw)!={'installationId','organizationId','agentId','cameraId'} or not all(uuid(v) for v in raw.values()):
        raise ValueError('invalid_auto_scope')
    return raw


def active(unit):
    return subprocess.run(['systemctl','is-active','--quiet',unit],timeout=5,check=False).returncode==0


def profile_ready(row):
    # Traverse only real directories beneath the known cloud root using
    # openat. The tenant cannot redirect this root reader through symlinks.
    from contextlib import ExitStack
    def opened(stack,name,dir_fd=None,directory=False):
        flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|(os.O_DIRECTORY if directory else 0)
        fd=os.open(name,flags,dir_fd=dir_fd)
        stack.callback(os.close,fd)
        return fd
    with ExitStack() as stack:
        cloud=opened(stack,CLOUD,directory=True)
        install=opened(stack,row['installationId'],cloud,directory=True)
        root=opened(stack,'state',install,directory=True)
        fd=opened(stack,'ordinary-profiles.json',root)
        st=os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_mode&0o077: return False
        with os.fdopen(os.dup(fd),'rb') as f:
            raw=f.read(2*1024**2+1)
        if len(raw)>2*1024**2: return False
        data=json.loads(raw)
        if data.get('schemaVersion')!=1 or data.get('agentId')!=row['agentId']: return False
        entry=data['cameras'][row['cameraId']]
        p=entry['profile']
        zones=p['zones']
        if p['cameraId']!=row['cameraId'] or p['organizationId']!=row['organizationId'] or not (
            time.time()*1000 < entry['expiresAt'] <= time.time()*1000+60000): return False
        if GOAL not in p['monitoringGoals'] or not any(z['zone_type'] in ('entry','exit') for z in zones) or not any(
            z['zone_type']=='general' and z.get('personRoleHint') in ('customer','shared') for z in zones) or not any(
            z['zone_type']=='general' and '[monitoria:mercadorias]' in z.get('description','') for z in zones): return False
        buffer=opened(stack,'clip-buffer',root,directory=True)
        camera=opened(stack,row['cameraId'],buffer,directory=True)
        with os.scandir(camera) as items:
            return any(re.fullmatch(r'\d{13}-\d{6}\.ts',f.name)
                and f.is_file(follow_symlinks=False) and time.time()-f.stat(follow_symlinks=False).st_mtime<90 for f in items)


def detector_ready(origin,key,org):
    opener=build_opener(ProxyHandler({}),NoRedirect())
    req=Request(origin+'/v1/capabilities',headers={'Authorization':'Bearer '+key})
    with opener.open(req,timeout=3) as res:
        data=json.loads(res.read(64*1024))
    return data.get('status')=='ready' and data.get('organizations')==[org]


def marker_ready(cam,broker):
    path=DATA/'auto-keys'/(cam+'.ready')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        return (st.st_uid==0 and stat.S_ISREG(st.st_mode) and st.st_mode&0o077==0
                and time.time()-st.st_mtime<120 and
                f.read(65).decode()==hashlib.sha256(broker.encode()).hexdigest())


def reconcile(settings,transport,inventory):
    opts=settings['ordinaryAuto']
    original=read_root(CONF)
    static={c['cameraId'] for c in original['cameras']}
    maximum=max(0,opts['maxCameras']-len(static))
    if original.get('qwen',{}).get('mode')!='dedicated' or original['qwen'].get('origin')!='http://127.0.0.1:18790':
        return
    if original['localOrigin'] not in ('http://127.0.0.1:18787','http://127.0.0.1:18788'):
        return
    if not active('monitoria-ordinary-station.service') or not active('monitoria-ordinary-qwen.service'):
        return
    # One-time install creates these secured directories and the service opts in.
    keys_dir=DATA/'auto-keys'
    for folder,mode in ((DATA,0o700),(keys_dir,0o700),(DETECTOR.parent,0o750)):
        st=folder.stat()
        if folder.is_symlink() or st.st_uid!=0 or stat.S_IMODE(st.st_mode)!=mode:
            raise ValueError('unsafe_auto_directory')
    if DETECTOR.parent.stat().st_gid!=opts['detectorGid']:
        raise ValueError('auto_detector_group')
    current=read_root(DATA/'auto-credentials.json',default={})
    local={r['installationId']:r for r in inventory['installations']}
    def eligible(row):
        installation=local.get(row['installationId'])
        if (row['cameraId'] in static or row['installationId'] in settings['protected'] or not installation
                or installation['organizationId']!=row['organizationId'] or installation.get('agentRuntime')!=RUNTIME
                or not active('monitoria-cloud-agent-'+row['installationId']+'.service')):
            return False
        try: return profile_ready(row)
        except (OSError,ValueError,KeyError,TypeError): return False
    reports=[]
    for cam,entry in current.items():
        try:
            row=scope(entry['scope'])
            if cam!=row['cameraId'] or not eligible(row): continue
            if marker_ready(cam,entry['broker']) and detector_ready(original['localOrigin'],entry['detector'],row['organizationId']):
                reports.append({**row,'digest':hashlib.sha256(entry['broker'].encode()).hexdigest()})
        except (OSError,ValueError,KeyError,TypeError): continue
    reply=transport(settings,PATH,{'ready':reports[:maximum]})
    if not isinstance(reply.get('candidates'),list): raise ValueError('invalid_auto_reply')
    next_rows={}
    candidates=[scope(row) for row in reply['candidates']]
    # Keep previously admitted cameras ahead of new ones under the cell limit.
    candidates.sort(key=lambda r:(r['cameraId'] not in current,r['cameraId']))
    for row in candidates:
        if len(next_rows)>=maximum: break
        if not eligible(row): continue
        cam=row['cameraId']
        old=current.get(cam,{})
        next_rows[cam]=old if old.get('scope')==row else {
            'scope':row,'broker':secrets.token_urlsafe(32),'detector':secrets.token_urlsafe(32)}
    # Write keys and detector access before publishing the station manifest.
    # Same-organization separate keys are intentional, one key per station.
    detector={}
    entries=[]
    atomic(DATA/'auto-credentials.json',next_rows)
    for cam,entry in next_rows.items():
        row=entry['scope']; org=row['organizationId']
        keyfile=keys_dir/(cam+'.json')
        atomic(keyfile,{entry['detector']:[org]})
        detector[entry['detector']]={'organizationId':org,'cameraId':cam}
        entries.append({'keys':str(keyfile),'camera':{
            **{k:row[k] for k in ('organizationId','cameraId','agentId')},
            'brokerToken':entry['broker'],'stateRoot':str(CLOUD/row['installationId']/'state')}})
    atomic(DETECTOR,detector,0o440,opts['detectorGid'])
    atomic(DATA/'auto-stations.json',entries)
    for cam in current.keys()-next_rows.keys():
        (keys_dir/(cam+'.json')).unlink(missing_ok=True)
        (keys_dir/(cam+'.ready')).unlink(missing_ok=True)



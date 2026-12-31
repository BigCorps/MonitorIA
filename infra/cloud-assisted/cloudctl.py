#!/usr/bin/env python3
"""Offline renderer + explicit local-only administration. Never SSHs or contacts a VPS."""
import argparse
import hashlib
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

HOST = 'vm-monitoria-cloud-01.vps.datavirtua.com.br'
ROOT = Path('/etc/monitoria-cloud')
BIN = '/opt/monitoria-cloud/agent-1.0.6'
MEDIA = '/opt/monitoria-cloud/mediamtx-1.21.1/mediamtx'
# Opt-in, immutable, hash-pinned Agent executables for NEW installations only.
# Rows without 'agentRuntime' (e.g. the Potengi pilot) keep BIN and render
# byte-identical units. FFmpeg/FFprobe/libs always come from the official BIN.
# cloud-link-782dd740: private pilot v2 (PR #154) with manualRtspUrl honored by
# the v1.0.2 runtime override; same build installed for the Potengi pilot.
AGENT_RUNTIMES = {
    'cloud-ordinary-976ec26b': {
        'directory': '/opt/monitoria-cloud/agent-cloud-ordinary-976ec26b',
        'sha256': '976ec26b8add8b7f2d2738525c8fc94075499a420752ca8b5bc45fe26bd6865d',
    },
    'cloud-link-782dd740': {
        'directory': '/opt/monitoria-cloud/agent-cloud-link-782dd740',
        'sha256': '782dd74064a8c6f92bc49f87e9f35b6acd0d2b867d45ba3e5f6c80fe4f147eab',
    },
}

def agent_executable(row):
    runtime = row.get('agentRuntime')
    return (AGENT_RUNTIMES[runtime]['directory'] if runtime else BIN) + '/monitoria-agent'
SPECIAL = [ipaddress.ip_network(x) for x in ['192.0.0.0/24','192.31.196.0/24','192.52.193.0/24','192.88.99.0/24','192.175.48.0/24','198.18.0.0/15','224.0.0.0/3']]

def checked_uuid(value):
    if str(uuid.UUID(value)) != value: raise ValueError('noncanonical_uuid')
    return value

def public_v4(value):
    if not isinstance(value,str): raise ValueError('invalid_address_type')
    address = ipaddress.IPv4Address(value)
    if not address.is_global or any(address in n for n in SPECIAL): raise ValueError('reserved_address')
    return str(address)

def linux_user(identity):
    alphabet='0123456789abcdefghijklmnopqrstuvwxyz'; number=int(uuid.UUID(identity)); result=''
    while number: number, remainder=divmod(number,36); result=alphabet[remainder]+result
    return 'mc'+result.rjust(25,'0')

def strict(obj, fields):
    if not isinstance(obj,dict) or set(obj)!=set(fields): raise ValueError('invalid_fields')

LITE_MODE = 'push_android_lite'
LITE_RUNTIME = 'cloud-ordinary-976ec26b'

def is_lite(row):
    return row['sources'][0].get('ingestMode') == LITE_MODE

def media_unit(row):
    identity=row['installationId']
    return f'monitoria-lite@{identity}.service' if is_lite(row) else f'monitoria-cloud-media-{identity}.service'

def lite_unit():
    # Read the same template in a checkout and on a staged VM. Never accept
    # a template path from an installation or a provisioning request.
    source=Path(__file__).resolve().parent.parent/'android-lite/monitoria-lite@.service'
    if not source.is_file(): source=Path('/opt/monitoria-lite/monitoria-lite@.service')
    return source.read_text()

GIB = 1024**3

def lite_visit_size(kbps):
    # Kept standalone on the VM. Equality with the preflight is regression tested.
    hour = sum(kbps) * 450000
    media = (hour * (31 * 60 + 35) * 6 + 299) // 300
    need = 22 * GIB + 65536 + 128 * 1024**2 + GIB + media
    return (need * 10 + 9 * GIB - 1) // (9 * GIB)

def lite_pair(visit):
    pending=isinstance(visit,dict) and set(visit)=={'kbps'}
    if not pending: strict(visit, ['checkout', 'entrance', 'kbps'])
    rates=visit['kbps']
    if (not isinstance(rates,list) or len(rates)!=2 or
        not all(type(x)==int and 1<=x<=100000 for x in rates)):
        raise ValueError('lite_visit_rates')
    if pending: return []  # Reserve once, before camera IDs are assigned during pairing.
    pair=[visit['checkout'],visit['entrance']]
    if not all(isinstance(v,str) and checked_uuid(v) for v in pair) or len(set(pair))!=2:
        raise ValueError('lite_visit_pair')
    return pair

def validate(spec):
    return _validate_inventory(spec, lite_visit_size)


def _validate_inventory(spec, visit_size):
    """Shared schema. The Cloud entry point always enforces the 30h local floor."""
    strict(spec,['sshCidr','installations'])
    network=ipaddress.ip_network(spec['sshCidr'],strict=True)
    if network.version!=4 or network.prefixlen<24: raise ValueError('ssh_cidr_too_broad')
    public_v4(str(network.network_address))
    rows=spec['installations']
    if not isinstance(rows,list) or not rows: raise ValueError('installation_required')
    ids=set(); slots=set(); cameras=set(); ingress_ports=set()
    for row in rows:
        base=['installationId','organizationId','networkSlot','storageGiB','backend','sources']
        if 'liteVisit' in row:
            base.append('liteVisit')
        if 'agentRuntime' in row:
            strict(row,base+['agentRuntime'])
            if row['agentRuntime'] not in AGENT_RUNTIMES: raise ValueError('unknown_agent_runtime')
        else: strict(row,base)
        checked_uuid(row['installationId']);checked_uuid(row['organizationId'])
        slot=row['networkSlot'];size=row['storageGiB']
        if type(slot)!=int or not 1<=slot<=200 or slot in slots or row['installationId'] in ids: raise ValueError('duplicate_or_invalid_identity')
        if 'liteVisit' in row:
            visit=row['liteVisit']
            pair=lite_pair(visit)
            if set(pair) & cameras: raise ValueError('duplicate_camera')
            cameras.update(pair)
            if type(size)!=int or not visit_size(visit['kbps'])<=size<=4096:
                raise ValueError('lite_visit_storage')
        elif type(size)!=int or not 2<=size<=8: raise ValueError('storage_limit')
        ids.add(row['installationId']);slots.add(slot)
        if not isinstance(row['backend'],list) or not 1<=len(row['backend'])<=12: raise ValueError('backend_required')
        hosts=set()
        for backend in row['backend']:
            strict(backend,['host','addresses'])
            if not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?',backend['host']) or backend['host'] in hosts: raise ValueError('invalid_backend_host')
            hosts.add(backend['host'])
            if not isinstance(backend['addresses'],list) or not 1<=len(backend['addresses'])<=16: raise ValueError('invalid_addresses')
            for address in backend['addresses']: public_v4(address)
        if not isinstance(row['sources'],list) or len(row['sources'])!=1: raise ValueError('source_limit')
        for source in row['sources']:
            if isinstance(source,dict) and source.get('ingestMode')==LITE_MODE:
                strict(source,['sourceId','protocol','ingestMode','ingressPort'])
                checked_uuid(source['sourceId'])
                if source['sourceId'] in cameras: raise ValueError('duplicate_camera')
                cameras.add(source['sourceId'])
                if source['protocol']!='ml1' or row.get('agentRuntime')!=LITE_RUNTIME or 'monitoria.cam' not in hosts:
                    raise ValueError('invalid_lite_installation')
                port=source['ingressPort']
                if type(port)!=int or not 21000<=port<=21999 or port in ingress_ports:
                    raise ValueError('invalid_or_duplicate_ingress')
                ingress_ports.add(port)
                continue
            if 'liteVisit' in row: raise ValueError('lite_visit_requires_lite')
            if set(source) not in ({'sourceId','protocol','address','port'}, {'sourceId','protocol','address','port','ingestMode','ingressPort'}, {'sourceId','protocol','port','ingestMode','ingressPort'}):
                raise ValueError('invalid_source_contract')
            checked_uuid(source['sourceId'])
            if source.get('ingestMode')=='push_rtmp_link':
                if 'address' in source: raise ValueError('link_mode_never_pins_camera_ip')
            else: public_v4(source['address'])
            if source['sourceId'] in cameras: raise ValueError('duplicate_camera')
            cameras.add(source['sourceId'])
            if source['protocol'] not in ('rtsp','rtmp') or type(source['port'])!=int or source['port'] not in ([554,8554] if source['protocol']=='rtsp' else [1935]): raise ValueError('unsupported_protocol_or_port')
            if 'ingestMode' in source:
                if source['ingestMode'] not in ('push_rtmp','push_rtmp_link') or source['protocol'] != 'rtmp' or source['port'] != 1935: raise ValueError('push_mode_requires_rtmp')
                if source['ingestMode']=='push_rtmp_link' and 'address' in source: raise ValueError('link_mode_never_pins_camera_ip')
                if source['ingestMode']=='push_rtmp' and 'address' not in source: raise ValueError('push_ip_required')
                ingress_port=source['ingressPort']
                if type(ingress_port)!=int or not (ingress_port==444 or 21000<=ingress_port<=21999) or ingress_port in ingress_ports: raise ValueError('invalid_or_duplicate_ingress')
                ingress_ports.add(ingress_port)
    return spec

def mount_unit(identity): return 'var-lib-monitoria\\x2dcloud-'+identity.replace('-','\\x2d')+'.mount'

def atomic(path, data, mode=0o600):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    if path.is_symlink(): raise ValueError('symlink_rejected')
    content=data.encode()
    if path.exists() and path.read_bytes()==content:
        os.chmod(path,mode);return
    fd,name=tempfile.mkstemp(dir=path.parent)
    try:
        os.fchmod(fd,mode)
        with os.fdopen(fd,'wb') as stream: stream.write(content);stream.flush();os.fsync(stream.fileno())
        os.replace(name,path)
    finally:
        if os.path.exists(name): os.unlink(name)

def render(spec, destination):
    files = _templates(validate(spec))
    destination = Path(destination)
    for path,(content,mode) in files.items(): atomic(destination/path.lstrip('/'),content,mode)
    return files


def _templates(spec):
    """Build in memory only. No writes or operations on this host."""
    files={}
    def put(path,content,mode=0o600): files[path]=(content,mode)
    interfaces=[];forward=[];nat=[];ingress_forward=[];ingress_dnat=[]
    for row in spec['installations']:
        identity=row['installationId'];slot=row['networkSlot'];user=linux_user(identity)
        ns='mc-'+identity;interface='mch'+str(slot);peer='mcn'+str(slot)
        state='/var/lib/monitoria-cloud/'+identity;config='/etc/monitoria-cloud/'+identity
        network_unit='monitoria-cloud-network-'+identity+'.service'
        mount=mount_unit(identity);target='monitoria-cloud-'+identity+'.target'
        interfaces.append('"'+interface+'"')
        source=row['sources'][0]
        lite=is_lite(row)
        listener=media_unit(row)
        is_push=source.get('ingestMode') in ('push_rtmp','push_rtmp_link')
        is_link=source.get('ingestMode')=='push_rtmp_link'
        pairs=sorted({(b,443) for h in row['backend'] for b in h['addresses']}|({(source['address'],source['port'])} if not (is_push or lite) else set()))
        if lite:
            port=source['ingressPort']
            ingress_dnat.append(f'    iifname != "mch*" fib daddr type local tcp dport {port} dnat to 10.254.{slot}.2:{port}')
            ingress_forward.append(f'    iifname != "mch*" oifname "{interface}" ct status dnat ip daddr 10.254.{slot}.2 tcp dport {port} ct state new limit rate 30/minute burst 8 packets accept')
        elif is_push:
            # Link-based RTMP has a high-entropy, exact-path publishing capability.
            # The ingress is public but stays installation/port isolated and rate limited.
            # Legacy source-IP-pinned installations remain untouched.
            origin='' if is_link else f"ip saddr {source['address']} "
            ingress_forward.append(f"    {origin}ip daddr 10.254.{slot}.2 tcp dport 1935 ct state new limit rate 12/minute accept")
            ingress_dnat.append(f"    fib daddr type local {origin}tcp dport {source['ingressPort']} dnat to 10.254.{slot}.2:1935")
        elements=', '.join(a+' . '+str(p) for a,p in pairs)
        forward.append(f'  set allow_{slot} {{ type ipv4_addr . inet_service; elements = {{ {elements} }} }}')
        forward.append(f'  chain out_{slot} {{ ip saddr 10.254.{slot}.2 ip daddr . tcp dport @allow_{slot} accept; drop; }}')
        nat.append(f'    ip saddr 10.254.{slot}.2 masquerade')
        script=f'''#!/bin/bash
set -euo pipefail
if [[ "${{1:-}}" == down ]]; then
  ip netns del {ns} 2>/dev/null || true
  ip link del {interface} 2>/dev/null || true
  exit 0
fi
ip netns list | cut -d' ' -f1 | grep -Fxq {ns} || ip netns add {ns}
if ! ip link show {interface} >/dev/null 2>&1; then
  ip link add {interface} type veth peer name {peer}
  ip link set {peer} netns {ns}
fi
DELETE=""
if ip netns exec {ns} nft list table inet monitoria_tenant >/dev/null 2>&1; then DELETE="delete table inet monitoria_tenant"; fi
{{ printf '%s\n' "$DELETE"; cat {config}/namespace.nft; }} | ip netns exec {ns} nft -f -
ip address replace 10.254.{slot}.1/30 dev {interface}
ip link set {interface} up
ip -n {ns} address replace 10.254.{slot}.2/30 dev {peer}
ip -n {ns} link set {peer} up
ip -n {ns} link set lo up
ip -n {ns} address replace 10.253.0.1/32 dev lo
ip -n {ns} route replace default via 10.254.{slot}.1
ip netns exec {ns} sysctl -q -w net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1
[[ $(ip netns exec {ns} cat /proc/sys/net/ipv6/conf/all/disable_ipv6) == 1 ]]
mountpoint -q {state}
chown {user}:{user} {state}
chmod 0700 {state}
install -d -o {user} -g {user} -m 0700 {state}/state {state}/home {state}/tmp
'''
        put(f'/usr/local/lib/monitoria-cloud/net-{identity}.sh',script,0o700)
        put('/etc/systemd/system/'+mount,f'''[Unit]
Description=Bounded persistent MonitorIA volume {identity}
Before={network_unit}
[Mount]
What=/var/lib/monitoria-cloud-volumes/{identity}.img
Where={state}
Type=ext4
Options=loop,nodev,nosuid,noexec
[Install]
WantedBy=multi-user.target
''',0o644)
        put('/etc/systemd/system/'+network_unit,f'''[Unit]
Description=Isolated network and state {identity}
Requires=monitoria-cloud-firewall.service {mount}
After=monitoria-cloud-firewall.service {mount} network-online.target
Wants=network-online.target
PartOf={target}
Before=monitoria-cloud-agent-{identity}.service {listener}
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/lib/monitoria-cloud/net-{identity}.sh up
ExecStop=/usr/local/lib/monitoria-cloud/net-{identity}.sh down
[Install]
WantedBy={target}
''',0o644)
        hardening=f'''User={user}
Group={user}
UMask=0077
NetworkNamespacePath=/run/netns/{ns}
BindReadOnlyPaths={config}/hosts:/etc/hosts {config}/resolv.conf:/etc/resolv.conf
Environment=HOME={state}/home
Environment=TMPDIR={state}/tmp
WorkingDirectory={state}
NoNewPrivileges=yes
PrivateTmp=yes
TemporaryFileSystem=/tmp:rw,nodev,nosuid,noexec,size=64M /var/tmp:rw,nodev,nosuid,noexec,size=64M
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
ProtectKernelLogs=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
CapabilityBoundingSet=
AmbientCapabilities=
LockPersonality=yes
ReadWritePaths={state}
InaccessiblePaths=/var/lib/monitoria-cloud-volumes /root /home
ProtectProc=invisible
LimitCORE=0
TasksMax=128
Restart=always
RestartSec=10
TimeoutStopSec=45
StandardOutput=null
StandardError=null
'''
        closure=''
        if 'liteVisit' in row:
            pair=','.join(lite_pair(row['liteVisit']))
            if pair: closure='Environment=MONITORIA_RUBI_CLOSURE_CAMERA_IDS='+pair+'\n'
        if lite:
            preflight=f'ExecStartPre=/usr/bin/python3 -sEB /opt/monitoria-lite/gateway.py %i --check 10.254.{slot}.2 {port}'
            if closure:
                preflight+=' '+pair
            elif 'liteVisit' in row:
                preflight='ExecStartPre=/usr/bin/false'  # Pairing only, ingress is forbidden.
            template=lite_unit()
            if template.count('ExecStart=')!=1: raise ValueError('invalid_lite_template')
            put('/etc/systemd/system/'+listener,template.replace('ExecStart=',preflight+'\nExecStart='),0o644)
        for kind in (('agent',) if lite else ('agent','media')):
            # Bun os.networkInterfaces()/getifaddrs needs AF_NETLINK on Linux.
            # MediaMTX does not enumerate interfaces; keep its narrower sandbox.
            address_families = 'AF_INET AF_UNIX AF_NETLINK' if kind == 'agent' else 'AF_INET AF_UNIX'
            unit=f'monitoria-cloud-{kind}-{identity}.service'
            common=f'''[Unit]
Description=MonitorIA cloud {kind} {identity}
BindsTo={network_unit}
After={network_unit}
PartOf={target}
StartLimitIntervalSec=3600
StartLimitBurst=30
[Service]
{hardening}'''
            common += f'RestrictAddressFamilies={address_families}\n'
            extra=(f'''ExecStart={agent_executable(row)} service
Environment=MONITORIA_CONFIG_DIR={state}/state
Environment=MONITORIA_FFMPEG_PATH={BIN}/ffmpeg/ffmpeg
Environment=MONITORIA_FFPROBE_PATH={BIN}/ffmpeg/ffprobe
Environment=LD_LIBRARY_PATH={BIN}/ffmpeg/lib
Environment=MONITORIA_LOG_LEVEL=error
{closure}{('Environment=MONITORIA_ORDINARY_PROFILE_SYNC=1' + chr(10)) if row.get('agentRuntime')=='cloud-ordinary-976ec26b' else ''}MemoryMax=1024M
CPUQuota=100%
''') if kind=='agent' else f'''LoadCredential=relay.json:{config}/relay.json
ExecStart={MEDIA} ${{CREDENTIALS_DIRECTORY}}/relay.json
MemoryMax=256M
CPUQuota=50%
'''
            put('/etc/systemd/system/'+unit,common+extra+'[Install]\nWantedBy='+target+'\n',0o644)
        put('/etc/systemd/system/'+target,f'''[Unit]
Description=Persistent customer runtime {identity}
Requires={network_unit} monitoria-cloud-agent-{identity}.service {listener}
After={network_unit}
[Install]
WantedBy=multi-user.target
''',0o644)
        tenant_origin='' if is_link else (f"ip saddr {source['address']} " if is_push else '')
        tenant_input=(f"    {tenant_origin}ip daddr 10.254.{slot}.2 tcp dport 1935 ct state new limit rate 12/minute accept\n" if is_push else '')
        if lite:
            tenant_input=f'    iifname "{peer}" ip daddr 10.254.{slot}.2 tcp dport {port} ct state new limit rate 30/minute burst 8 packets accept'
        put(config+'/namespace.nft',f"""table inet monitoria_tenant {{
  set approved {{ type ipv4_addr . inet_service; elements = {{ {elements} }} }}
  chain output {{ type filter hook output priority 0; policy drop;
    oifname lo accept
    ct state established,related accept
    ip daddr . tcp dport @approved accept
  }}
  chain input {{ type filter hook input priority 0; policy drop;
    iifname lo accept
    ct state established,related accept
{tenant_input.rstrip()}
  }}
  chain forward {{ type filter hook forward priority 0; policy drop; }}
}}
""")
        hosts='127.0.0.1 localhost\n'+''.join(f'{a} {h["host"]}\n' for h in row['backend'] for a in h['addresses'])
        put(config+'/hosts',hosts,0o644);put(config+'/resolv.conf','# No runtime DNS: approved pinned hosts only.\n',0o644)
        put(config+'/manifest.json',json.dumps(row,sort_keys=True,indent=2)+'\n')
    rules='\n'.join(forward)
    outbound='\n'.join(f'    iifname "mch{r["networkSlot"]}" jump out_{r["networkSlot"]}' for r in spec['installations'])
    firewall=f'''table inet monitoria_cloud {{
{rules}
  chain input {{ type filter hook input priority -10; policy drop;
    iifname lo accept
    iifname {{ {', '.join(interfaces)} }} drop
    ct state established,related accept
    ip saddr {spec['sshCidr']} tcp dport 22 accept
    udp sport 67 udp dport 68 accept
    ip protocol icmp limit rate 5/second accept
  }}
  chain forward {{ type filter hook forward priority -10; policy drop;
    ct state invalid drop
    ct state established,related accept
{chr(10).join(ingress_forward)}
{outbound}
  }}
}}
table ip monitoria_cloud_nat {{
  chain prerouting {{ type nat hook prerouting priority dstnat; policy accept;
{chr(10).join(ingress_dnat)}
  }}
  chain postrouting {{ type nat hook postrouting priority srcnat; policy accept;
{chr(10).join(nat)}
  }}
}}
'''
    put('/etc/monitoria-cloud/network.nft',firewall)
    put('/etc/monitoria-cloud/inventory.json',json.dumps(spec,sort_keys=True,indent=2)+'\n')
    put('/etc/sysctl.d/80-monitoria-cloud.conf','net.ipv4.ip_forward=1\n',0o644)
    put('/etc/systemd/system/monitoria-cloud-firewall.service','''[Unit]
Description=MonitorIA deny-by-default forwarding
After=systemd-sysctl.service nftables.service ufw.service
Before=network-online.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/lib/monitoria-cloud/cloudctl.py firewall
[Install]
WantedBy=multi-user.target
''',0o644)
    put('/etc/systemd/system/monitoria-cloud-health.service','''[Unit]
Description=MonitorIA sanitized capacity and availability snapshot
[Service]
Type=oneshot
ExecStart=/usr/local/lib/monitoria-cloud/cloudctl.py health
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/monitoria-cloud-health
''',0o644)
    put('/etc/systemd/system/monitoria-cloud-health.timer','''[Unit]
Description=MonitorIA health once a minute
[Timer]
OnBootSec=60
OnUnitActiveSec=60
[Install]
WantedBy=timers.target
''',0o644)
    put('/etc/systemd/system/monitoria-cloud-connectivity.service','''[Unit]
Description=Sanitized MonitorIA IPC and approved TLS checks
[Service]
Type=oneshot
ExecStart=/usr/local/lib/monitoria-cloud/verify-installation.py --all
TimeoutStartSec=500
UMask=0077
StandardOutput=null
StandardError=null
''',0o644)
    put('/etc/systemd/system/monitoria-cloud-connectivity.timer','''[Unit]
Description=MonitorIA connectivity after boot and every fifteen minutes
[Timer]
OnBootSec=90
OnUnitActiveSec=15min
[Install]
WantedBy=timers.target
''',0o644)
    return files

def file_sha256(path):
    value=hashlib.sha256()
    with open(path,'rb') as source:
        for chunk in iter(lambda:source.read(1024*1024),b''): value.update(chunk)
    return value.hexdigest()

def verify_agent_runtime(name, root=None):
    """Pinned runtime must exist, be root-owned, not writable by others and match its SHA-256."""
    spec=AGENT_RUNTIMES.get(name)
    if not spec: return False
    path=Path(root or spec['directory'])/'monitoria-agent'
    try:
        if path.is_symlink() or not path.is_file(): return False
        stat=path.stat()
        if stat.st_uid!=0 or stat.st_mode & 0o022 or not stat.st_mode & 0o100: return False
        return file_sha256(path)==spec['sha256']
    except OSError:
        return False

def local_root():
    if os.geteuid()!=0 or os.uname().nodename!=HOST: raise ValueError('authorized_target_host_required')

def call(args, **kwargs): return subprocess.run(args,check=True,**kwargs)

def apply(spec):
    local_root()
    with open('/run/lock/monitoria-cloud-apply.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        apply_locked(spec)

def lite_runtime_check(row):
    # Fail before any reservation if the pinned binary lacks journal support.
    name=row['agentRuntime']
    if not verify_agent_runtime(name): raise ValueError('agent_runtime_digest_mismatch')
    required={b'MONITORIA_RUBI_CLOSURE_CAMERA_IDS', b'.rubi-closure-v1', b'camera.set-rtsp'}
    with open(agent_executable(row),'rb') as source:
        tail=b''
        while required:
            chunk=source.read(1024*1024)
            if not chunk: raise ValueError('lite_runtime_missing_closure')
            chunk=tail+chunk
            required={k for k in required if k not in chunk}
            tail=chunk[-64:]

def lite_disk_check(required):
    volumes=Path('/var/lib/monitoria-cloud-volumes')
    if volumes.is_symlink(): raise ValueError('symlink_rejected')
    volume=volumes if volumes.exists() else Path('/var/lib')
    for path,floor in [(Path('/'),24),(Path('/var/lib'),20),(volume,20)]:
        shared=path.stat().st_dev==volume.stat().st_dev
        if shutil.disk_usage(path).free-(required if shared else 0)<floor*GIB:
            raise ValueError('lite_host_reserve_required')

def apply_locked(spec):
    local_root();validate(spec)
    # Never silently remove an existing customer from an aggregate inventory.
    if (ROOT/'inventory.json').exists():
        old=json.loads((ROOT/'inventory.json').read_text())
        current={r['installationId']:r for r in spec['installations']}
        for prior in old['installations']:
            if prior['installationId'] not in current: raise ValueError('customer_removal_requires_rollback')
            new=current[prior['installationId']]
            if new.get('liteVisit')!=prior.get('liteVisit'):
                before=prior.get('liteVisit')
                after=new.get('liteVisit')
                if (not isinstance(before,dict) or set(before)!={'kbps'} or not after or not lite_pair(after)
                   or before['kbps']!=after['kbps'] or {**prior,'liteVisit':after}!=new):
                    raise ValueError('lite_visit_requires_new_namespace')
                unit='monitoria-cloud-agent-'+new['installationId']+'.service'
                if subprocess.run(['systemctl','is-active','--quiet',unit]).returncode!=3:
                    raise ValueError('stop_pairing_agent_before_assignment')
            if is_lite(prior)!=is_lite(new): raise ValueError('lite_requires_new_namespace')
            if any(new[k]!=prior[k] for k in ['organizationId','networkSlot','storageGiB']): raise ValueError('identity_or_volume_resize_forbidden')
    previous={r['installationId']:r for r in old['installations']} if (ROOT/'inventory.json').exists() else {}
    for row in spec['installations']:
        if row!=previous.get(row['installationId']) and subprocess.run(['systemctl','is-active','--quiet','monitoria-cloud-'+row['installationId']+'.target']).returncode==0:
            raise ValueError('stop_target_before_reconfiguration')
    required=sum(r['storageGiB']*1024**3 for r in spec['installations'] if not Path('/var/lib/monitoria-cloud-volumes/'+r['installationId']+'.img').exists())
    pairs=[r for r in spec['installations'] if 'liteVisit' in r]
    if pairs and (required or any(r['installationId'] not in previous for r in spec['installations'])):
        lite_disk_check(required)
        for pair in pairs:
            if pair['installationId'] not in previous:
                lite_runtime_check(pair)
    elif shutil.disk_usage('/var/lib').free-required<20*1024**3: raise ValueError('host_disk_reserve_required')
    ROOT.mkdir(mode=0o700,exist_ok=True);os.chmod(ROOT,0o700)
    for row in spec['installations']:
        identity=row['installationId'];user=linux_user(identity)
        if subprocess.run(['id','-u',user],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:
            call(['useradd','--system','--user-group','--no-create-home','--home-dir','/var/lib/monitoria-cloud/'+identity+'/home','--shell','/usr/sbin/nologin',user])
        volume=Path('/var/lib/monitoria-cloud-volumes/'+identity+'.img');volume.parent.mkdir(mode=0o700,exist_ok=True)
        if volume.is_symlink(): raise ValueError('symlink_rejected')
        if not volume.exists():
            fd,pending=tempfile.mkstemp(prefix=identity+'.pending-',dir=volume.parent);os.close(fd)
            try:
                call(['fallocate','-l',str(row['storageGiB'])+'G',pending]);os.chmod(pending,0o600)
                call(['mkfs.ext4','-q','-m','1',pending])
                os.rename(pending,volume)
            finally:
                if os.path.exists(pending): os.unlink(pending)
        elif volume.stat().st_size!=row['storageGiB']*1024**3: raise ValueError('unexpected_volume_size')
        if subprocess.check_output(['blkid','-s','TYPE','-o','value',str(volume)],text=True).strip()!='ext4': raise ValueError('existing_volume_requires_manual_recovery')
        Path('/var/lib/monitoria-cloud/'+identity).mkdir(parents=True,mode=0o700,exist_ok=True)
        (ROOT/identity).mkdir(mode=0o700,exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        files=render(spec,temp)
        for path,(content,mode) in files.items(): atomic(path,content,mode)
    Path('/var/lib/monitoria-cloud-health').mkdir(mode=0o700,exist_ok=True)
    call(['systemctl','daemon-reload'])
    print('Prepared only. No runtime enabled or started. Configure local sources and approve key login before activate.')

def firewall():
    local_root()
    if not (ROOT/'host-secured').exists() or json.loads((ROOT/'host-secured').read_text()).get('sshCidr')!=json.loads((ROOT/'inventory.json').read_text())['sshCidr']: raise ValueError('verified_ssh_key_login_required')
    approved=json.loads((ROOT/'firewall-approved').read_text())
    secured=json.loads((ROOT/'host-secured').read_text())
    if not secured.get('hardenId') or approved.get('hardenId')!=secured['hardenId'] or approved.get('admin')!=secured.get('admin'):raise ValueError('stale_firewall_approval')
    if approved.get('postHardenKeyLogin') is not True or approved.get('sshCidr')!=json.loads((ROOT/'inventory.json').read_text())['sshCidr']:raise ValueError('fresh_ssh_key_login_required')
    for owner in ['nftables.service','ufw.service']:
        if subprocess.run(['systemctl','is-active','--quiet',owner]).returncode==0:raise ValueError('existing_firewall_owner_requires_review')
    # Only now, after console + second key session + fresh hardened key login.
    call(['systemctl','mask','nftables.service','ufw.service'])
    deletes=''
    for family,table in [('inet','monitoria_cloud'),('ip','monitoria_cloud_nat')]:
        if subprocess.run(['nft','list','table',family,table],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0:
            deletes+=f'delete table {family} {table}\n'
    payload=deletes+(ROOT/'network.nft').read_text()
    call(['nft','--check','-f','-'],input=payload.encode())
    call(['nft','-f','-'],input=payload.encode())
    call(['sysctl','-q','-w','net.ipv4.ip_forward=1'])

# Admission and upgrade signals share the same measurable host policy.
GIB = 1024 ** 3
HOST_DISK_RESERVE = 20 * GIB
NEW_INSTALLATION_GIB = 7
MIN_AVAILABLE_MEMORY = 2 * GIB

def capacity_status(spec, memory_available, memory_total, disk_free, cpu_count, load_one):
    """Pure capacity policy. No inventory count or fixed aggregate disk budget."""
    slots_left = 200 - len({row['networkSlot'] for row in spec['installations']})
    disk_headroom = disk_free - HOST_DISK_RESERVE
    load_ratio = load_one / max(1, cpu_count)
    memory_ratio = memory_available / max(1, memory_total)
    blocked = []
    warnings = []
    if slots_left <= 0: blocked.append('network_slots_exhausted')
    if disk_headroom < NEW_INSTALLATION_GIB * GIB: blocked.append('disk_reserve')
    elif disk_headroom < 3 * NEW_INSTALLATION_GIB * GIB: warnings.append('disk_upgrade')
    if memory_available < MIN_AVAILABLE_MEMORY: blocked.append('memory_reserve')
    elif memory_ratio < 0.30: warnings.append('memory_upgrade')
    if load_ratio > 0.70: blocked.append('cpu_load')
    elif load_ratio >= 0.60: warnings.append('cpu_upgrade')
    return {'canProvision': not blocked, 'blocked': blocked, 'warnings': warnings,
            'cpuCount': cpu_count, 'loadRatio': round(load_ratio, 3),
            'memoryAvailableBytes': memory_available, 'memoryTotalBytes': memory_total,
            'diskFreeBytes': disk_free, 'diskReserveBytes': HOST_DISK_RESERVE,
            'diskAdditionalInstallations': max(0, disk_headroom // (NEW_INSTALLATION_GIB * GIB)),
            'networkSlotsAvailable': slots_left, 'installations': len(spec['installations'])}

def current_capacity(spec):
    memory={line.split(':')[0]:line.split(':')[1].split()[0] for line in Path('/proc/meminfo').read_text().splitlines()}
    return capacity_status(spec, int(memory.get('MemAvailable','0'))*1024,
        int(memory.get('MemTotal','0'))*1024, shutil.disk_usage('/var/lib').free,
        os.cpu_count() or 1, os.getloadavg()[0])

def health():
    local_root();spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    memory={line.split(':')[0]:line.split(':')[1].strip() for line in Path('/proc/meminfo').read_text().splitlines()}
    host_firewall=all(subprocess.run(['nft','list','table',family,table],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0 for family,table in [('inet','monitoria_cloud'),('ip','monitoria_cloud_nat')])
    if not host_firewall:
        call(['sysctl','-q','-w','net.ipv4.ip_forward=0'])
        for row in spec['installations']: subprocess.run(['systemctl','stop','monitoria-cloud-'+row['installationId']+'.target'],check=False)
    result={'isolationHealthy':host_firewall,'load':os.getloadavg(),'memoryAvailable':memory['MemAvailable'],'hostDiskFree':shutil.disk_usage('/var/lib').free,'installations':[], 'capacity':current_capacity(spec)}
    for row in spec['installations']:
        identity=row['installationId'];state='/var/lib/monitoria-cloud/'+identity
        units={}
        for kind in ['agent','media']:
            unit=media_unit(row) if kind=='media' else f'monitoria-cloud-{kind}-{identity}.service'
            output=subprocess.run(['systemctl','show',unit,'-p','ActiveState','-p','NRestarts','-p','MemoryCurrent','-p','CPUUsageNSec'],capture_output=True,text=True)
            units[kind]=dict(line.split('=',1) for line in output.stdout.splitlines() if '=' in line)
        active=any(unit.get('ActiveState')=='active' for unit in units.values())
        isolated=subprocess.run(['ip','netns','exec','mc-'+identity,'nft','list','table','inet','monitoria_tenant'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
        if active and not isolated:
            result['isolationHealthy']=False
            subprocess.run(['systemctl','stop','monitoria-cloud-'+identity+'.target'],check=False)
        traffic=subprocess.run(['ip','-j','-s','link','show','mch'+str(row['networkSlot'])],capture_output=True,text=True)
        counters=json.loads(traffic.stdout or '[]')
        result['installations'].append({'installationId':identity,'services':units,'diskFree':shutil.disk_usage(state).free if os.path.ismount(state) else None,
            'traffic':counters[0].get('stats64',{}) if counters else {}})
    directory=Path('/var/lib/monitoria-cloud-health');directory.mkdir(mode=0o700,exist_ok=True)
    for n in [2,1]:
        source=directory/f'{n}.json'
        if source.exists(): os.replace(source,directory/f'{n+1}.json')
    if (directory/'latest.json').exists(): os.replace(directory/'latest.json',directory/'1.json')
    atomic(directory/'latest.json',json.dumps(result,sort_keys=True)+'\n')
    capacity=result['capacity']
    if capacity['blocked'] or capacity['warnings']:
        print('MonitorIA capacity: '+','.join(capacity['blocked']+capacity['warnings']), file=sys.stderr)
    if not result['isolationHealthy']: raise ValueError('isolation_lost_runtime_stopped')

def runtime(identity, rollback=False, pair_lite=False):
    local_root();checked_uuid(identity)
    spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    if not any(r['installationId']==identity for r in spec['installations']): raise ValueError('unknown_installation')
    target='monitoria-cloud-'+identity+'.target'
    if rollback:
        call(['systemctl','disable','--now',target]);return
    row=next(r for r in spec['installations'] if r['installationId']==identity)
    if pair_lite and not is_lite(row): raise ValueError('not_a_lite_installation')
    if 'liteVisit' in row:
        if not pair_lite and not lite_pair(row['liteVisit']): raise ValueError('lite_visit_pair_pending')
        lite_runtime_check(row)
        lite_disk_check(0)
    if is_lite(row):
        # The Linux Agent must be paired before a Lite key can be issued.
        # Only the final activation may start the ingress listener.
        if not pair_lite:
            config=Path('/etc/monitoria-lite')/identity
            if not config.is_dir() or config.is_symlink() or config.stat().st_uid!=0 or config.stat().st_mode & 0o077:
                raise ValueError('private_lite_config_required')
            for name in ['privkey.pem','fullchain.pem','gateway.json']:
                path=config/name
                if not path.is_file() or path.is_symlink() or path.stat().st_uid!=0 or path.stat().st_mode & 0o077:
                    raise ValueError('private_lite_config_required')
    elif not (ROOT/identity/'relay.json').is_file() or not Path(agent_executable(row)).is_file() or not Path(MEDIA).is_file(): raise ValueError('local_artifacts_and_source_required')
    if 'liteVisit' not in row and row.get('agentRuntime') and not verify_agent_runtime(row['agentRuntime']): raise ValueError('agent_runtime_digest_mismatch')
    firewall()
    call(['systemctl','enable','monitoria-cloud-firewall.service','monitoria-cloud-health.timer','monitoria-cloud-connectivity.timer'])
    call(['systemctl','start','monitoria-cloud-firewall.service','monitoria-cloud-health.timer','monitoria-cloud-connectivity.timer'])
    if pair_lite:
        call(['systemctl','start','monitoria-cloud-agent-'+identity+'.service'])
        return
    call(['systemctl','enable','--now',target])

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['render','apply','firewall','health','activate','prepare-lite-pair','rollback'])
    parser.add_argument('--spec',type=Path);parser.add_argument('--output',type=Path);parser.add_argument('--installation')
    args=parser.parse_args()
    if args.command in ['render','apply']:
        spec=json.loads(args.spec.read_text())
        if args.command=='render': render(spec,args.output)
        else: apply(spec)
    elif args.command=='firewall':firewall()
    elif args.command=='health':health()
    else:runtime(args.installation,args.command=='rollback',args.command=='prepare-lite-pair')

if __name__=='__main__':
    try: main()
    except (ValueError,KeyError,TypeError,AttributeError,OSError,subprocess.CalledProcessError):
        # Never include subprocess stderr, URLs, source file contents or secrets.
        print('Operation rejected; verify target, manifest, prerequisites and local service state.',file=sys.stderr)
        sys.exit(1)


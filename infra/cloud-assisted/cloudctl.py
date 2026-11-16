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

def validate(spec):
    strict(spec,['sshCidr','installations'])
    network=ipaddress.ip_network(spec['sshCidr'],strict=True)
    if network.version!=4 or network.prefixlen<24: raise ValueError('ssh_cidr_too_broad')
    public_v4(str(network.network_address))
    rows=spec['installations']
    if not isinstance(rows,list) or not 1<=len(rows)<=6: raise ValueError('installation_limit')
    ids=set(); slots=set(); cameras=set(); disk=0
    for row in rows:
        strict(row,['installationId','organizationId','networkSlot','storageGiB','backend','sources'])
        checked_uuid(row['installationId']);checked_uuid(row['organizationId'])
        slot=row['networkSlot'];size=row['storageGiB']
        if type(slot)!=int or not 1<=slot<=200 or slot in slots or row['installationId'] in ids: raise ValueError('duplicate_or_invalid_identity')
        if type(size)!=int or not 2<=size<=8: raise ValueError('storage_limit')
        ids.add(row['installationId']);slots.add(slot);disk+=size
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
            strict(source,['sourceId','protocol','address','port'])
            checked_uuid(source['sourceId'])
            if source['protocol']=='rtmp_push_remote':
                if source['address']!='pending':raise ValueError('remote_source_address_must_be_pending')
            else:
                public_v4(source['address'])
            if source['sourceId'] in cameras: raise ValueError('duplicate_camera')
            cameras.add(source['sourceId'])
            protocol=source['protocol'];port=source['port']
            if type(port)!=int:raise ValueError('unsupported_protocol_or_port')
            if protocol in ('rtmp_push','rtmp_push_remote'):
                # A unique external port is assigned per tenant. Unknown public
                # origin is permitted ONLY in remote enrollment mode, with a
                # permanently closed firewall until explicit nft timeout window.
                if port!=20000+slot:raise ValueError('push_port_must_match_slot')
            elif protocol not in ('rtsp','rtmp') or port not in ([554,8554] if protocol=='rtsp' else [1935]):
                raise ValueError('unsupported_protocol_or_port')
    if disk>40: raise ValueError('host_storage_budget')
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
    spec=validate(spec);destination=Path(destination)
    files={}
    def put(path,content,mode=0o600): files[path]=(content,mode)
    interfaces=[];forward=[];nat=[];ingress=[];dnat=[];remote_gates=[];remote_routes=[]
    for row in spec['installations']:
        identity=row['installationId'];slot=row['networkSlot'];user=linux_user(identity)
        ns='mc-'+identity;interface='mch'+str(slot);peer='mcn'+str(slot)
        state='/var/lib/monitoria-cloud/'+identity;config='/etc/monitoria-cloud/'+identity
        network_unit='monitoria-cloud-network-'+identity+'.service'
        mount=mount_unit(identity);target='monitoria-cloud-'+identity+'.target'
        interfaces.append('"'+interface+'"')
        push=next((s for s in row['sources'] if s['protocol']=='rtmp_push'),None)
        remote=next((s for s in row['sources'] if s['protocol']=='rtmp_push_remote'),None)
        gate_id='mg'+identity.replace('-','')[:23]
        gate_state='/var/lib/monitoria-cloud-gates/'+identity
        pairs=sorted({(b,443) for h in row['backend'] for b in h['addresses']}|
                     {(s['address'],s['port']) for s in row['sources'] if s['protocol'] not in ('rtmp_push','rtmp_push_remote')})
        elements=', '.join(a+' . '+str(p) for a,p in pairs)
        if push:
            pubip=push['address'];pubport=push['port']
            ingress.append(f'    ip saddr {pubip} ip daddr 10.254.{slot}.2 tcp dport 1935 ct state new accept')
            dnat.append(f'    ip saddr {pubip} ip daddr 45.231.133.85 tcp dport {pubport} dnat to 10.254.{slot}.2:1935')
        if remote:
            # DNAT alone does NOT open the port. ALL inbound RTMP packets,
            # including ESTABLISHED, traverse a fail-closed tenant gate
            # BEFORE the generic conntrack accept. This enforces expiry in
            # the kernel even if MediaMTX fails to close an active session.
            dnat.append(f'    ip daddr 45.231.133.85 tcp dport {remote["port"]} dnat to 10.254.{slot}.2:1935')
            remote_routes.append(f'    ip daddr 10.254.{slot}.2 tcp dport 1935 jump remote_gate_{slot}')
            remote_gates.append(f"""  chain remote_gate_{slot} {{
    ct state new ip daddr . tcp dport @remote_enroll limit rate 8/second burst 16 packets accept
    ct state established,related ip daddr . tcp dport @remote_enroll accept
    ip saddr . ip daddr . tcp dport @remote_pinned accept
    drop
  }}""")
        forward.append(f'  set allow_{slot} {{ type ipv4_addr . inet_service; elements = {{ {elements} }} }}')
        forward.append(f'  chain out_{slot} {{ ip saddr 10.254.{slot}.2 ip daddr . tcp dport @allow_{slot} accept; drop; }}')
        # SNAT only Agent-initiated backend connections. Replies to a
        # remote publisher were initiated OUTSIDE this namespace and must
        # retain reverse-DNAT semantics, never be masqueraded twice.
        nat.append(f'    ip saddr 10.254.{slot}.2 ct direction original masquerade')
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
Before=monitoria-cloud-agent-{identity}.service monitoria-cloud-media-{identity}.service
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
RestrictAddressFamilies=AF_INET AF_UNIX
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
        if remote:
            gate_unit='monitoria-cloud-remote-gate-'+identity+'.service'
            put('/etc/systemd/system/'+gate_unit,f'''[Unit]
Description=Private RTMP enrollment authenticator {identity}
BindsTo={network_unit}
After={network_unit}
PartOf={target}
[Service]
Type=simple
User={gate_id}
Group={gate_id}
NetworkNamespacePath=/run/netns/{ns}
WorkingDirectory={gate_state}
ExecStart=/usr/bin/python3 /usr/local/lib/monitoria-cloud/remote-rtmp-gate.py serve --state {gate_state}/state.json
Restart=always
RestartSec=3
NoNewPrivileges=yes
UMask=0077
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths={gate_state}
InaccessiblePaths=/var/lib/monitoria-cloud-volumes {state} /root /home {config}
RestrictAddressFamilies=AF_INET AF_UNIX
CapabilityBoundingSet=
AmbientCapabilities=
MemoryMax=128M
CPUQuota=30%
LimitCORE=0
StandardOutput=null
StandardError=null
[Install]
WantedBy={target}
''',0o644)
        for kind in ('agent','media'):
            unit=f'monitoria-cloud-{kind}-{identity}.service'
            gate_require=(f'Requires=monitoria-cloud-remote-gate-{identity}.service\nAfter=monitoria-cloud-remote-gate-{identity}.service\n' if remote and kind=='media' else '')
            common=f'''[Unit]
Description=MonitorIA cloud {kind} {identity}
BindsTo={network_unit}
After={network_unit}
{gate_require}PartOf={target}
StartLimitIntervalSec=3600
StartLimitBurst=30
[Service]
{hardening}'''
            extra=(f'''ExecStart={BIN}/monitoria-agent service
Environment=MONITORIA_CONFIG_DIR={state}/state
Environment=MONITORIA_FFMPEG_PATH={BIN}/ffmpeg/ffmpeg
Environment=MONITORIA_FFPROBE_PATH={BIN}/ffmpeg/ffprobe
Environment=LD_LIBRARY_PATH={BIN}/ffmpeg/lib
Environment=MONITORIA_LOG_LEVEL=error
MemoryMax=1024M
CPUQuota=100%
''') if kind=='agent' else f'''LoadCredential=relay.json:{config}/relay.json
ExecStart={MEDIA} ${{CREDENTIALS_DIRECTORY}}/relay.json
MemoryMax=256M
CPUQuota=50%
'''
            put('/etc/systemd/system/'+unit,common+extra+'[Install]\nWantedBy='+target+'\n',0o644)
        gate_target=(' monitoria-cloud-remote-gate-'+identity+'.service') if remote else ''
        put('/etc/systemd/system/'+target,f'''[Unit]
Description=Persistent customer runtime {identity}
Requires={network_unit} monitoria-cloud-agent-{identity}.service monitoria-cloud-media-{identity}.service{gate_target}
After={network_unit}
[Install]
WantedBy=multi-user.target
''',0o644)
        namespace_push_input=(f'    iifname "{peer}" ip saddr {push["address"]} ip daddr 10.254.{slot}.2 tcp dport 1935 ct state new accept\n' if push else
          f'    iifname "{peer}" ip daddr 10.254.{slot}.2 tcp dport 1935 ct state new accept\n' if remote else '')
        # The remote publisher connects inbound to MediaMTX. Allow only replies
        # on that established flow; never grant new outbound WAN connections.
        namespace_push_reply=('    ct state established,related accept\n' if (push or remote) else '')
        put(config+'/namespace.nft',f"""table inet monitoria_tenant {{
  set approved {{ type ipv4_addr . inet_service; elements = {{ {elements} }} }}
  chain output {{ type filter hook output priority 0; policy drop;
    oifname lo accept
{namespace_push_reply}    ip daddr . tcp dport @approved accept
  }}
  chain input {{ type filter hook input priority 0; policy drop;
    iifname lo accept
    ct state established,related accept
{namespace_push_input}  }}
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
{chr(10).join(remote_gates)}
  set remote_enroll {{ type ipv4_addr . inet_service; flags timeout; }}
  set remote_pinned {{ type ipv4_addr . ipv4_addr . inet_service; }}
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
{chr(10).join(remote_routes)}
    ct state established,related accept
{chr(10).join(ingress)}
{outbound}
  }}
}}
table ip monitoria_cloud_nat {{
  chain prerouting {{ type nat hook prerouting priority dstnat; policy accept;
{chr(10).join(dnat)}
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
    for path,(content,mode) in files.items(): atomic(destination/path.lstrip('/'),content,mode)
    return files

def local_root():
    if os.geteuid()!=0 or os.uname().nodename!=HOST: raise ValueError('authorized_target_host_required')

def call(args, **kwargs): return subprocess.run(args,check=True,**kwargs)

def apply(spec):
    local_root()
    with open('/run/lock/monitoria-cloud-apply.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        apply_locked(spec)

def apply_locked(spec):
    local_root();validate(spec)
    # Never silently remove an existing customer from an aggregate inventory.
    if (ROOT/'inventory.json').exists():
        old=json.loads((ROOT/'inventory.json').read_text())
        current={r['installationId']:r for r in spec['installations']}
        for prior in old['installations']:
            if prior['installationId'] not in current: raise ValueError('customer_removal_requires_rollback')
            new=current[prior['installationId']]
            if any(new[k]!=prior[k] for k in ['organizationId','networkSlot','storageGiB']): raise ValueError('identity_or_volume_resize_forbidden')
    previous={r['installationId']:r for r in old['installations']} if (ROOT/'inventory.json').exists() else {}
    for row in spec['installations']:
        if row!=previous.get(row['installationId']) and subprocess.run(['systemctl','is-active','--quiet','monitoria-cloud-'+row['installationId']+'.target']).returncode==0:
            raise ValueError('stop_target_before_reconfiguration')
    required=sum(r['storageGiB']*1024**3 for r in spec['installations'] if not Path('/var/lib/monitoria-cloud-volumes/'+r['installationId']+'.img').exists())
    if shutil.disk_usage('/var/lib').free-required<20*1024**3: raise ValueError('host_disk_reserve_required')
    ROOT.mkdir(mode=0o700,exist_ok=True);os.chmod(ROOT,0o700)
    for row in spec['installations']:
        identity=row['installationId'];user=linux_user(identity)
        if subprocess.run(['id','-u',user],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:
            call(['useradd','--system','--user-group','--no-create-home','--home-dir','/var/lib/monitoria-cloud/'+identity+'/home','--shell','/usr/sbin/nologin',user])
        if row['sources'][0]['protocol']=='rtmp_push_remote':
            gateuser='mg'+identity.replace('-','')[:23]
            gatepath=Path('/var/lib/monitoria-cloud-gates')/identity
            if subprocess.run(['id','-u',gateuser],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode:
                call(['useradd','--system','--user-group','--no-create-home','--home-dir',str(gatepath),'--shell','/usr/sbin/nologin',gateuser])
            gatepath.mkdir(parents=True,exist_ok=True,mode=0o700)
            os.chmod(gatepath,0o700)
            import pwd
            info=pwd.getpwnam(gateuser);os.chown(gatepath,info.pw_uid,info.pw_gid)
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
    # Dynamic enrollment never survives reboot: fail closed. Restore ONLY a
    # root-owned, authenticated, verified origin pin for each tenant.
    from importlib.util import spec_from_file_location, module_from_spec
    module_path=Path(__file__).with_name('remote-rtmp-controller.py')
    if any(r['sources'][0]['protocol']=='rtmp_push_remote' for r in json.loads((ROOT/'inventory.json').read_text())['installations']):
        spec=spec_from_file_location('remote_rtmp_controller',module_path)
        module=module_from_spec(spec);spec.loader.exec_module(module)
        module.restore_pins()
    call(['sysctl','-q','-w','net.ipv4.ip_forward=1'])

def health():
    local_root();spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    memory={line.split(':')[0]:line.split(':')[1].strip() for line in Path('/proc/meminfo').read_text().splitlines()}
    host_firewall=all(subprocess.run(['nft','list','table',family,table],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0 for family,table in [('inet','monitoria_cloud'),('ip','monitoria_cloud_nat')])
    if not host_firewall:
        call(['sysctl','-q','-w','net.ipv4.ip_forward=0'])
        for row in spec['installations']: subprocess.run(['systemctl','stop','monitoria-cloud-'+row['installationId']+'.target'],check=False)
    result={'isolationHealthy':host_firewall,'load':os.getloadavg(),'memoryAvailable':memory['MemAvailable'],'hostDiskFree':shutil.disk_usage('/var/lib').free,'installations':[]}
    for row in spec['installations']:
        identity=row['installationId'];state='/var/lib/monitoria-cloud/'+identity
        units={}
        for kind in ['agent','media']:
            output=subprocess.run(['systemctl','show',f'monitoria-cloud-{kind}-{identity}.service','-p','ActiveState','-p','NRestarts','-p','MemoryCurrent','-p','CPUUsageNSec'],capture_output=True,text=True)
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
    if not result['isolationHealthy']: raise ValueError('isolation_lost_runtime_stopped')

def runtime(identity, rollback=False):
    local_root();checked_uuid(identity)
    spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    if not any(r['installationId']==identity for r in spec['installations']): raise ValueError('unknown_installation')
    target='monitoria-cloud-'+identity+'.target'
    if rollback:
        call(['systemctl','disable','--now',target]);return
    if not (ROOT/identity/'relay.json').is_file() or not Path(BIN+'/monitoria-agent').is_file() or not Path(MEDIA).is_file(): raise ValueError('local_artifacts_and_source_required')
    firewall()
    call(['systemctl','enable','monitoria-cloud-firewall.service','monitoria-cloud-health.timer','monitoria-cloud-connectivity.timer'])
    call(['systemctl','start','monitoria-cloud-firewall.service','monitoria-cloud-health.timer','monitoria-cloud-connectivity.timer'])
    call(['systemctl','enable','--now',target])

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['render','apply','firewall','health','activate','rollback'])
    parser.add_argument('--spec',type=Path);parser.add_argument('--output',type=Path);parser.add_argument('--installation')
    args=parser.parse_args()
    if args.command in ['render','apply']:
        spec=json.loads(args.spec.read_text())
        if args.command=='render': render(spec,args.output)
        else: apply(spec)
    elif args.command=='firewall':firewall()
    elif args.command=='health':health()
    else:runtime(args.installation,args.command=='rollback')

if __name__=='__main__':
    try: main()
    except (ValueError,KeyError,TypeError,AttributeError,OSError,subprocess.CalledProcessError):
        # Never include subprocess stderr, URLs, source file contents or secrets.
        print('Operation rejected; verify target, manifest, prerequisites and local service state.',file=sys.stderr)
        sys.exit(1)

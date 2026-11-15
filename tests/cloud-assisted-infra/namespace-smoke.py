"""Disposable-container integration only; never executes against a VPS."""
import json,os,pathlib,subprocess,sys,tempfile,time
sys.path.insert(0,'/repo/infra/cloud-assisted')
import cloudctl
sys.path.insert(0,'/repo/tests/cloud-assisted-infra')
from test_cloud_infra import manifest,uid,artifacts

def run(args,**kw):return subprocess.run(args,check=True,**kw)
with tempfile.TemporaryDirectory() as directory:
    run(['mount','-o','remount,rw','/proc/sys']) # Container mount only; writes below target tenant network namespaces.
    spec=manifest();files=cloudctl.render(spec,directory)
    # Install fixture files only INSIDE this disposable Ubuntu container.
    for target,(text,mode) in files.items():cloudctl.atomic(target,text,mode)
    run(['nft','--check','-f','/etc/monitoria-cloud/network.nft'])
    for row in spec['installations']:
        run(['nft','--check','-f','/etc/monitoria-cloud/'+row['installationId']+'/namespace.nft'])
    run(['bash','-n','/repo/infra/cloud-assisted/bootstrap-host.sh','/repo/infra/cloud-assisted/secure-host.sh'])
    run(['shellcheck','-e','SC1091','/repo/infra/cloud-assisted/bootstrap-host.sh','/repo/infra/cloud-assisted/secure-host.sh'])
    with tempfile.TemporaryDirectory() as staging:
        staged=pathlib.Path(staging);binary=staged/'binary';binary.write_text('fixture');binary.chmod(0o777);os.chown(binary,65534,65534)
        artifacts.secure_tree(staged)
        assert binary.stat().st_uid==0 and binary.stat().st_gid==0 and binary.stat().st_mode & 0o777==0o755
        assert staged.stat().st_mode & 0o777==0o755
    # Stub executables satisfy systemd's path existence checks, not product QA.
    for name in [cloudctl.BIN+'/monitoria-agent',cloudctl.MEDIA,'/usr/local/lib/monitoria-cloud/cloudctl.py','/usr/local/lib/monitoria-cloud/verify-installation.py']:
        cloudctl.atomic(name,'#!/bin/sh\nexit 0\n',0o755)
    units=[p for p in files if p.startswith('/etc/systemd/system/') and (p.endswith('.service') or p.endswith('.mount') or p.endswith('.timer') or p.endswith('.target'))]
    run(['systemd-analyze','verify',*units])
    processes=[]
    try:
        for row in spec['installations']:
            identity=row['installationId'];user=cloudctl.linux_user(identity);state='/var/lib/monitoria-cloud/'+identity
            run(['useradd','--system','--user-group','--no-create-home',user])
            pathlib.Path(state).mkdir(parents=True)
            run(['mount','-t','tmpfs','-o','size=16M,nodev,nosuid','tmpfs',state])
            run(['/usr/local/lib/monitoria-cloud/net-'+identity+'.sh','up'])
            cloudctl.atomic(state+'/state/private-proof',identity+'\n');run(['chown',user+':'+user,state+'/state/private-proof'])
            command=['ip','netns','exec','mc-'+identity,'runuser','-u',user,'--','python3','-c',"import socket; s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('10.253.0.1',8554));s.listen();\nwhile True:\n c,a=s.accept();c.sendall("+repr(identity.encode())+");c.close()"]
            processes.append(subprocess.Popen(command))
        time.sleep(.2)
        for row in spec['installations']:
            identity=row['installationId'];user=cloudctl.linux_user(identity);other=uid(2 if row['networkSlot']==1 else 1)
            prefix=['ip','netns','exec','mc-'+identity,'runuser','-u',user,'--','python3','-c']
            probe="import socket; s=socket.create_connection(('10.253.0.1',8554),timeout=1);assert s.recv(1024).decode()=="+repr(identity)
            run(prefix+[probe])
            for address in ['10.254.1.1','10.254.2.2','169.254.169.254','127.0.0.2']:
                # Unapproved public and private destinations must never connect.
                probe="import socket; s=socket.socket();s.settimeout(.2);assert s.connect_ex(("+repr(address)+",8554))!=0"
                run(prefix+[probe])
            result=subprocess.run(prefix+["from pathlib import Path;Path('/var/lib/monitoria-cloud/"+other+"/state/private-proof').read_bytes()"],capture_output=True)
            assert result.returncode!=0
        print('Ubuntu 22.04: systemd/nft/shell validation and TWO isolated namespaces passed. No Agent/camera/VM homologation claimed.')
    finally:
        for process in processes:process.terminate()
        for process in processes:process.wait(timeout=5)

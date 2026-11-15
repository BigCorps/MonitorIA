"""Disposable Ubuntu22 container ONLY. Stage pinned official archives; start unpaired core/IPC.
Never contacts a backend, pairs a real Agent or runs install.sh/native compilation.
"""
import importlib.util,json,os,pathlib,pwd,socket,subprocess,sys,tempfile,time
assert pathlib.Path('/.dockerenv').exists() and os.uname().nodename!='vm-monitoria-cloud-01.vps.datavirtua.com.br'
sys.path.insert(0,'/repo/infra/cloud-assisted')
import cloudctl
module=importlib.util.spec_from_file_location('artifacts','/repo/infra/cloud-assisted/stage-artifacts.py');artifacts=importlib.util.module_from_spec(module);module.loader.exec_module(artifacts)
# Only this disposable-container test replaces the hostname guard.
artifacts.local_root=lambda:None
pathlib.Path('/opt/monitoria-cloud').mkdir(parents=True,exist_ok=True)
artifacts.stage(pathlib.Path('/artifacts/agent.tar.gz'),pathlib.Path('/artifacts/mediamtx.tar.gz'),artifacts.MEDIA_SHA)
subprocess.run([cloudctl.BIN+'/monitoria-agent','self-test'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
subprocess.run(['useradd','--system','--user-group','--no-create-home','mcsmoke'],check=True)
user=pwd.getpwnam('mcsmoke')
with tempfile.TemporaryDirectory() as directory:
 root=pathlib.Path(directory);os.chown(root,user.pw_uid,user.pw_gid)
 for name in ['state','home']:(root/name).mkdir(mode=0o700);os.chown(root/name,user.pw_uid,user.pw_gid)
 env={**os.environ,'HOME':str(root/'home'),'MONITORIA_CONFIG_DIR':str(root/'state'),'MONITORIA_FFMPEG_PATH':cloudctl.BIN+'/ffmpeg/ffmpeg','MONITORIA_FFPROBE_PATH':cloudctl.BIN+'/ffmpeg/ffprobe','LD_LIBRARY_PATH':cloudctl.BIN+'/ffmpeg/lib'}
 for name in ['ffmpeg','ffprobe']:subprocess.run([cloudctl.BIN+'/ffmpeg/'+name,'-version'],env=env,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
 core=subprocess.Popen(['runuser','-u','mcsmoke','--',cloudctl.BIN+'/monitoria-agent','service'],cwd=root,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 try:
  endpoint=root/'state/ipc.json'
  for _ in range(100):
   if endpoint.exists():break
   if core.poll() is not None:raise RuntimeError('official_core_exited')
   time.sleep(.1)
  data=json.loads(endpoint.read_text());assert data['transport']=='tcp' and data['host']=='127.0.0.1'
  for command in ['status','camera.list','queue.stats']:
   with socket.create_connection(('127.0.0.1',data['port']),timeout=5) as sock:
    sock.sendall((json.dumps({'protocol':1,'id':'test','token':data['token'],'command':command})+'\n').encode());buf=b''
    while b'\n' not in buf:buf+=sock.recv(65536)
   response=json.loads(buf.split(b'\n')[0]);assert response['ok'] is True
   if command=='status':assert response['data']['paired'] is False
  assert not pathlib.Path('/var/lib/monitoria/agent.json').exists()
  print('Official pinned Linux1.0.5: real archive staging, self-test, FFmpeg/FFprobe and unpaired IPC passed on Ubuntu22. No pairing/camera/cloud homologation claimed.')
 finally:
  core.terminate()
  try:core.wait(timeout=10)
  except subprocess.TimeoutExpired:core.kill();core.wait()

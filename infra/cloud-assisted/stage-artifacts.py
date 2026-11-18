#!/usr/bin/env python3
"""Stage already-downloaded approved artifacts; no remote downloads or native builds."""
import argparse,hashlib,json,os,shutil,sys,tarfile,tempfile
from pathlib import Path
from cloudctl import AGENT_RUNTIMES,HOST,atomic,local_root,verify_agent_runtime
MEDIA_SHA='653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee'
AGENT_SHA='13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e'

def digest(path):
    with open(path,'rb') as source:return hashlib.file_digest(source,'sha256').hexdigest() if hasattr(hashlib,'file_digest') else streamed(source)
def streamed(source):
    value=hashlib.sha256()
    for chunk in iter(lambda:source.read(1024*1024),b''):value.update(chunk)
    return value.hexdigest()
def unpack(archive,target):
    root=Path(target).resolve()
    with tarfile.open(archive,'r:gz') as tar:
        for member in tar.getmembers():
            dest=(root/member.name).resolve()
            if not dest.is_relative_to(root) or member.isdev() or member.isfifo():raise ValueError('archive_rejected')
            if member.issym() or member.islnk():
                link=(dest.parent/member.linkname).resolve() if member.issym() else (root/member.linkname).resolve()
                if not link.is_relative_to(root):raise ValueError('archive_link_rejected')
            # The tar digests must be verified before this function is called.
            tar.extract(member,root)

def secure_tree(root):
    for path in [root,*root.rglob('*')]:
        os.chown(path,0,0,follow_symlinks=False)
        if not path.is_symlink():path.chmod(0o755 if path.is_dir() or path.stat().st_mode & 0o111 else 0o644)

def stage(agent,media,media_sha):
    local_root()
    if media_sha!=MEDIA_SHA:raise ValueError('approved_media_digest_required')
    if digest(agent)!=AGENT_SHA or digest(media)!=media_sha:raise ValueError('artifact_digest_mismatch')
    for archive,version,sha in [(agent,'agent-1.0.6',AGENT_SHA),(media,'mediamtx-1.21.1',media_sha)]:
        target=Path('/opt/monitoria-cloud')/version
        if target.exists():
            receipt=json.loads((target/'.verified.json').read_text())
            if receipt['archiveSha256']!=sha or any(digest(target/p)!=h for p,h in receipt['files'].items()):raise ValueError('immutable_artifact_changed')
            secure_tree(target)
            continue
        with tempfile.TemporaryDirectory(dir='/opt/monitoria-cloud') as temp:
            unpack(archive,temp);source=Path(temp)
            if version.startswith('agent'):
                # Official tar has one top-level directory; never flatten arbitrary input.
                expected=source/'monitoria-agent-linux-x64'
                if set(source.iterdir())!={expected} or not expected.is_dir():raise ValueError('agent_archive_layout_mismatch')
                source=expected
                for name in ['monitoria-agent','ffmpeg','ffprobe','lib']:
                    if not (source/name).exists():raise ValueError('agent_layout_mismatch')
                (source/'ffmpeg-runtime').mkdir()
                shutil.move(source/'ffmpeg',source/'ffmpeg-runtime/ffmpeg');shutil.move(source/'ffprobe',source/'ffmpeg-runtime/ffprobe');shutil.move(source/'lib',source/'ffmpeg-runtime/lib');(source/'ffmpeg-runtime').rename(source/'ffmpeg')
            elif not (source/'mediamtx').is_file():raise ValueError('media_layout_mismatch')
            # Deliberately do not run bundled install.sh (singleton installer).
            for unused in source.glob('*.sh'):unused.unlink()
            files={str(p.relative_to(source)):digest(p) for p in source.rglob('*') if p.is_file() and not p.is_symlink()}
            atomic(source/'.verified.json',json.dumps({'archiveSha256':sha,'files':files})+'\n',0o644)
            secure_tree(source)
            os.rename(source,target)
    print('Approved immutable binaries staged; no service installed or started.')
def stage_cloud_agent(name,executable,base=Path('/opt/monitoria-cloud')):
    """Install a pinned cloud Agent executable into its OWN immutable directory.
    Never touches agent-1.0.6 (official) nor any running installation."""
    local_root()
    spec=AGENT_RUNTIMES.get(name)
    if not spec:raise ValueError('unknown_agent_runtime')
    executable=Path(executable)
    if executable.is_symlink() or not executable.is_file() or digest(executable)!=spec['sha256']:raise ValueError('artifact_digest_mismatch')
    target=Path(base)/Path(spec['directory']).name
    if target.exists():
        if not verify_agent_runtime(name,target):raise ValueError('immutable_artifact_changed')
        print('Pinned cloud Agent already staged and verified; nothing changed.');return
    with tempfile.TemporaryDirectory(dir=base) as temp:
        source=Path(temp)/'runtime';source.mkdir()
        shutil.copyfile(executable,source/'monitoria-agent')
        if digest(source/'monitoria-agent')!=spec['sha256']:raise ValueError('artifact_digest_mismatch')
        atomic(source/'.verified.json',json.dumps({'runtime':name,'files':{'monitoria-agent':spec['sha256']}})+'\n',0o644)
        secure_tree(source);(source/'monitoria-agent').chmod(0o755)
        os.rename(source,target)
    print('Pinned cloud Agent staged; no service installed, started or restarted.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--agent',type=Path);parser.add_argument('--mediamtx',type=Path);parser.add_argument('--mediamtx-sha256',default=MEDIA_SHA)
    parser.add_argument('--cloud-agent-runtime',choices=sorted(AGENT_RUNTIMES));parser.add_argument('--cloud-agent',type=Path);args=parser.parse_args()
    try:
        if args.cloud_agent_runtime or args.cloud_agent:
            if not (args.cloud_agent_runtime and args.cloud_agent) or args.agent or args.mediamtx:parser.error('use --cloud-agent-runtime with --cloud-agent only')
            stage_cloud_agent(args.cloud_agent_runtime,args.cloud_agent)
        else:
            if not (args.agent and args.mediamtx):parser.error('--agent and --mediamtx are required')
            stage(args.agent,args.mediamtx,args.mediamtx_sha256)
    except (ValueError,OSError,KeyError,tarfile.TarError):print('Artifact staging rejected; verify approved release and layout.',file=sys.stderr);sys.exit(1)

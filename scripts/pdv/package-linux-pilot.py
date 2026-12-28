#!/usr/bin/env python3
"""Package the unchanged shared Core; pinned public1.0.6 is a dependency/rollback source, never a publish target."""
import argparse, hashlib, json, os, pathlib, shutil, stat, subprocess, tarfile, tempfile

def require(condition, message='Safety check failed'):
    if not condition:
        raise ValueError(message)
ROOT = pathlib.Path(__file__).resolve().parents[2]
BASE_SHA = '13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e'
BASE_URL = 'https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6/monitoria-agent-linux-x64.tar.gz'

def digest(p):
    h = hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()

def package(binary, archive, out, source):
    require(len(source) == 40 and all((c in '0123456789abcdef' for c in source)))
    require(digest(archive) == BASE_SHA, 'Pinned official dependency archive mismatch')
    out = out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    name = 'monitoria-agent-pdv-linux-x64-1.0.6-' + source[:12]
    target = out / name
    require(not target.exists(), 'Never overwrite a candidate')
    with tempfile.TemporaryDirectory(prefix='monitoria-pdv-pack-') as td:
        with tarfile.open(archive) as tar:
            tar.extractall(td, filter='data')
        base = pathlib.Path(td) / 'monitoria-agent-linux-x64'
        target.mkdir(mode=493)
        shutil.copy2(binary, target / 'monitoria-agent')
        os.chmod(target / 'monitoria-agent', 493)
        media = target / 'ffmpeg'
        media.mkdir()
        for f in ('ffmpeg', 'ffprobe', 'LICENSE.txt', 'FFMPEG-ORIGEM.txt'):
            require((base / f).is_file(), f)
            shutil.copy2(base / f, media / f)
        shutil.copytree(base / 'lib', media / 'lib', symlinks=True)
        for f in (ROOT / 'packaging/linux/pdv').iterdir():
            if f.is_file():
                shutil.copy2(f, target / f.name)
        shutil.copy2(ROOT / 'docs/pdv-legal/DREAMS-LINUX-TEMPORAL-PARITY.md', target / 'README.md')
        for f in ('verify.py', 'install.py'):
            os.chmod(target / f, 493)
        for f in ('ffmpeg', 'ffprobe'):
            os.chmod(media / f, 493)
        files = {}
        for f in sorted(target.rglob('*')):
            if f.is_symlink():
                require(f.resolve().is_relative_to(target) and f.exists())
                files[f.relative_to(target).as_posix()] = {'symlink': os.readlink(f)}
            elif f.is_file():
                files[f.relative_to(target).as_posix()] = {'sha256': digest(f), 'mode': stat.S_IMODE(f.stat().st_mode)}
        manifest = {'contractVersion': 1, 'version': '1.0.6', 'variant': 'pdv-diagnostic-pilot', 'architecture': 'linux-x64', 'sourceCommit': source, 'ordinaryCoreSha256': digest(base / 'monitoria-agent'), 'dependencyArchive': {'url': BASE_URL, 'sha256': BASE_SHA}, 'preservePairing': True, 'automaticActivation': False, 'productionReconciliationReady': False, 'physicalPilotValidated': False, 'files': files}
        (target / 'pilot-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
        subprocess.run(['python3', str(target / 'verify.py')], check=True)
        artifact = out / (name + '.tar.gz')
        with tarfile.open(artifact, 'w:gz') as tar:
            tar.add(target, arcname=name)
        (out / 'SHA256SUMS.txt').write_text(digest(artifact) + '  ' + artifact.name + '\n')
        shutil.copy2(target / 'pilot-manifest.json', out / 'pilot-manifest.json')
        return artifact
if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--binary', type=pathlib.Path, required=True)
    p.add_argument('--base-archive', type=pathlib.Path, required=True)
    p.add_argument('--output', type=pathlib.Path, required=True)
    p.add_argument('--source', required=True)
    a = p.parse_args()
    print(package(a.binary, a.base_archive, a.output, a.source))

#!/usr/bin/env python3
"""Integrity only: trust the separately obtained archive SHA256, not a self-signed manifest."""
import hashlib, json, os, pathlib, stat, subprocess, sys

def require(condition, message='Safety check failed'):
    if not condition:
        raise ValueError(message)

def digest(p):
    h = hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()

def verify(root):
    root = pathlib.Path(root).resolve()
    m = json.loads((root / 'pilot-manifest.json').read_text())
    require(m['variant'] == 'pdv-diagnostic-pilot' and m['architecture'] == 'linux-x64' and (m['version'] == '1.0.6'))
    require(m['productionReconciliationReady'] is False and m['automaticActivation'] is False)
    expected = set(m['files'])
    actual = set()
    for p in root.rglob('*'):
        rel = p.relative_to(root).as_posix()
        if rel == 'pilot-manifest.json':
            continue
        if p.is_symlink():
            require(rel in expected and p.resolve().is_relative_to(root) and p.exists(), 'Unsafe link')
            actual.add(rel)
            require(m['files'][rel] == {'symlink': os.readlink(p)})
        elif p.is_file():
            actual.add(rel)
            require(rel in expected and m['files'][rel] == {'sha256': digest(p), 'mode': stat.S_IMODE(p.stat().st_mode)}, 'File mismatch')
    require(actual == expected, 'Unexpected or missing package file')
    env = {**os.environ, 'LD_LIBRARY_PATH': str(root / 'ffmpeg/lib'), 'MONITORIA_FFMPEG_PATH': str(root / 'ffmpeg/ffmpeg'), 'MONITORIA_FFPROBE_PATH': str(root / 'ffmpeg/ffprobe')}
    info = json.loads(subprocess.check_output([str(root / 'monitoria-agent'), 'pdv-pilot-info'], env=env, text=True, timeout=20))
    require(info['variant'] == 'pdv-diagnostic-pilot' and info['coreVersion'] == '1.0.6' and info['diagnosticOnly'] and info['temporalEnabled'] and info['activityEnabled'])
    require(not info['experimentalTimingEnabled'] and (not info['productionReconciliationReady']))
    for tool in ('ffmpeg', 'ffprobe'):
        subprocess.run([str(root / 'ffmpeg' / tool), '-version'], env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    subprocess.run([str(root / 'monitoria-agent'), 'self-test'], env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    return m
if __name__ == '__main__':
    try:
        m = verify(pathlib.Path(__file__).parent)
        print(json.dumps({'integrity': 'verified', 'sourceCommit': m['sourceCommit'], 'productionReconciliationReady': False}))
    except Exception:
        sys.exit('Package verification failed; no installation performed.')

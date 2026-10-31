#!/usr/bin/env python3
"""Explicit upgrade only. Never pairs, activates a camera, changes secrets or deletes state."""
import argparse, fcntl, json, os, pathlib, re, shutil, subprocess, sys, tempfile, time

def require(condition, message='Safety check failed'):
    if not condition:
        raise ValueError(message)
sys.dont_write_bytecode = True
from verify import verify, digest
PREFIX = pathlib.Path('/opt/monitoria')
STATE = pathlib.Path('/var/lib/monitoria')
BACKUPS = pathlib.Path('/var/lib/monitoria-pdv-upgrades')
UNIT = pathlib.Path('/etc/systemd/system/monitoria-agent.service')
PACKAGE = pathlib.Path(__file__).resolve().parent
SERVICE = 'monitoria-agent.service'

def command(args, **kw):
    return subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60, **kw)

def ctl(*args):
    return command(['systemctl', *args, SERVICE])

def service_env():
    return {**os.environ, 'LD_LIBRARY_PATH': str(PREFIX / 'ffmpeg/lib')}

def ready(pilot):
    for _ in range(40):
        try:
            ctl('is-active', '--quiet')
            if pilot:
                raw = subprocess.check_output(['runuser', '-u', 'monitoria', '--', str(PREFIX / 'monitoria-agent'), 'pdv-pilot-readiness'], env=service_env(), stderr=subprocess.DEVNULL, text=True, timeout=10)
                v = json.loads(raw)
                require(v['serviceVariantConfirmed'] and v['productionReconciliationReady'] is False and (v['endToEndReady'] is False))
            else:
                command(['runuser', '-u', 'monitoria', '--', str(PREFIX / 'monitoria-agent'), 'status'], env=service_env())
            return
        except subprocess.CalledProcessError as e:
            if pilot and e.returncode == 2:
                try:
                    v = json.loads(e.output)
                    require(v['serviceVariantConfirmed'] and (not v['productionReconciliationReady']) and (not v['endToEndReady']))
                    return
                except Exception:
                    pass
        except Exception:
            pass
        time.sleep(0.5)
    raise RuntimeError('Service readiness failed')

def private_root_dir(p):
    return not p.is_symlink() and p.stat().st_uid == 0 and (p.stat().st_mode & 63 == 0)

def snapshot():
    BACKUPS.mkdir(mode=448, parents=True, exist_ok=True)
    require(private_root_dir(BACKUPS))
    path = pathlib.Path(tempfile.mkdtemp(prefix='upgrade-', dir=BACKUPS))
    shutil.copytree(PREFIX, path / 'application', symlinks=True)
    shutil.copy2(UNIT, path / 'unit')
    (path / 'previous.json').write_text(json.dumps({'pilot': digest(PREFIX / 'monitoria-agent') != verify_manifest()['ordinaryCoreSha256']}))
    return path

def verify_manifest():
    return json.loads((PACKAGE / 'pilot-manifest.json').read_text())

def restore(backup, pilot):
    ctl('stop')
    stage = pathlib.Path(tempfile.mkdtemp(prefix='.monitoria-restore-', dir=PREFIX.parent))
    shutil.rmtree(stage)
    shutil.copytree(backup / 'application', stage, symlinks=True)
    displaced = PREFIX.with_name('.monitoria-displaced-' + str(time.time_ns())) if PREFIX.exists() else None
    if displaced:
        PREFIX.rename(displaced)
    try:
        stage.rename(PREFIX)
    except BaseException:
        if displaced:
            displaced.rename(PREFIX)
        raise
    shutil.copy2(backup / 'unit', UNIT)
    command(['systemctl', 'daemon-reload'])
    # A crash-looping service exhausts StartLimitBurst; clear it so recovery can start.
    ctl('reset-failed')
    ctl('start')
    ready(pilot)
    if displaced:
        shutil.rmtree(displaced)

def preflight(require_healthy=True):
    require(os.geteuid() == 0, 'Run with sudo')
    require(os.uname().machine == 'x86_64')
    release = pathlib.Path('/etc/os-release').read_text()
    require(re.search('^ID=.?ubuntu.?$', release, re.M), 'Ubuntu required')
    require(not PREFIX.is_symlink() and (not STATE.is_symlink()) and (not UNIT.is_symlink()) and (not (PREFIX / 'monitoria-agent').is_symlink()) and STATE.is_dir() and PREFIX.is_dir() and UNIT.is_file())
    require(pathlib.Path('/run/systemd/system').is_dir(), 'A running systemd is required')
    if require_healthy:
        require(shutil.disk_usage(PREFIX.parent).free >= 2 * 1024 ** 3 and shutil.disk_usage(STATE).free >= 2 * 1024 ** 3, '2GiB free required')
        command(['runuser', '-u', 'monitoria', '--', str(PREFIX / 'monitoria-agent'), 'status'], env=service_env())

def upgrade():
    m = verify(PACKAGE)
    preflight()
    if digest(PREFIX / 'monitoria-agent') != m['ordinaryCoreSha256']:
        info = json.loads(subprocess.check_output([str(PREFIX / 'monitoria-agent'), 'pdv-pilot-info'], env=service_env(), text=True, timeout=15))
        require(info['variant'] == 'pdv-diagnostic-pilot' and (not info['productionReconciliationReady']))
    backup = snapshot()
    previous = json.loads((backup / 'previous.json').read_text())['pilot']
    stage = None
    displaced = None
    try:
        ctl('stop')
        stage = pathlib.Path(tempfile.mkdtemp(prefix='.monitoria-pdv-stage-', dir=PREFIX.parent))
        shutil.rmtree(stage)
        shutil.copytree(PREFIX, stage, symlinks=True)
        shutil.copy2(PACKAGE / 'monitoria-agent', stage / 'monitoria-agent')
        old = stage / 'ffmpeg'
        if old.is_symlink():
            old.unlink()
        elif old.exists():
            shutil.rmtree(old)
        shutil.copytree(PACKAGE / 'ffmpeg', old, symlinks=True)
        os.chmod(stage, 493)
        tmp = STATE / 'pdv-tmp'
        require(not tmp.is_symlink())
        tmp.mkdir(mode=448, exist_ok=True)
        import pwd
        uid = pwd.getpwnam('monitoria')
        fd = os.open(tmp, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fchown(fd, uid.pw_uid, uid.pw_gid)
            os.fchmod(fd, 448)
        finally:
            os.close(fd)
        displaced = PREFIX.with_name('.monitoria-pdv-displaced-' + str(time.time_ns()))
        PREFIX.rename(displaced)
        stage.rename(PREFIX)
        stage = None
        shutil.copy2(PACKAGE / SERVICE, UNIT)
        command(['systemctl', 'daemon-reload'])
        ctl('reset-failed')
        ctl('start')
        ready(True)
        if not previous:
            (BACKUPS / 'common-backup').write_text(backup.name + '\n')
        (BACKUPS / 'latest-backup').write_text(backup.name + '\n')
        shutil.rmtree(displaced)
        displaced = None
        print('Pilot installed; pairing/state/queues preserved. Server activation and reconciliation remain unverified.')
    except BaseException:
        try:
            restore(backup, previous)
        except BaseException:
            print('Automatic recovery incomplete. Preserve the private backup and stop the pilot.', file=sys.stderr)
        raise
    finally:
        if stage and stage.exists():
            shutil.rmtree(stage)

def rollback():
    preflight(False)
    name = (BACKUPS / 'common-backup').read_text().strip()
    require(re.fullmatch('upgrade-[a-z0-9_]+', name))
    backup = BACKUPS / name
    require(backup.parent == BACKUPS and private_root_dir(backup))
    require(digest(backup / 'application/monitoria-agent') == verify_manifest()['ordinaryCoreSha256'])
    restore(backup, False)
    print('Common Linux1.0.6 restored. Pilot queues retained; no data or pairing deleted.')

def main():
    p = argparse.ArgumentParser()
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument('--check', action='store_true')
    g.add_argument('--upgrade', action='store_true')
    g.add_argument('--rollback', action='store_true')
    p.add_argument('--acknowledge-pilot', action='store_true')
    args = p.parse_args()
    if args.check:
        verify(PACKAGE)
        print('Package verified; no installation or activation performed.')
        return
    require(args.acknowledge_pilot, 'Explicit --acknowledge-pilot required')
    require(os.geteuid() == 0)
    fd = os.open('/run/lock/monitoria-pdv-upgrade.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 384)
    with os.fdopen(fd, 'w') as lock:
        require(os.fstat(lock.fileno()).st_uid == 0 and os.fstat(lock.fileno()).st_mode & 63 == 0)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.upgrade:
            upgrade()
        else:
            rollback()
if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('Operation failed; inspect service status locally. No credentials are logged. Never uninstall or delete /var/lib/monitoria.')

#!/usr/bin/env python3
"""Local native PG17.6 test gate. No network, published port, mounted state or Supabase."""
import argparse
import json
import os
import pathlib
import subprocess
import tempfile
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[3]
FILES = [
    'pdv-legal-storage-postgres.test.ts',
    'pdv-legal-atomic-batch-postgres.test.ts',
    'pdv-legal-budget-postgres.test.ts',
    'pdv-legal-lease-postgres.test.ts',
    'pdv-dreams-dual-zone-fiscal-postgres.test.ts',
    'pdv-temporal-reconciliation-postgres.test.ts',
]


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True, help='Existing Node22 executable')
    parser.add_argument('--tsx-loader', required=True, help='Existing tsx loader.mjs; installs nothing')
    args = parser.parse_args()
    version = subprocess.check_output([args.node, '--version'], text=True).strip()
    if not version.startswith('v22.'):
        raise ValueError('Node22 required')
    # Never pull implicitly or use a running/shared database/container.
    image = json.loads(subprocess.check_output(['docker', 'image', 'inspect', 'postgres:17.6-alpine'], text=True))[0]
    name = 'pdv-fiscal-audit-' + uuid.uuid4().hex[:12]
    try:
        run('docker', 'run', '--pull=never', '--detach', '--name', name, '--network', 'none',
            '--memory=1g', '--cpus=2', '--pids-limit=256', '--tmpfs', '/var/lib/postgresql/data:rw,size=512m',
            '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', image['Id'], stdout=subprocess.DEVNULL)
        for _ in range(60):
            # Ignore the entrypoint's temporary initialization server.
            ready = subprocess.run(['docker', 'exec', name, 'sh', '-c', 'test "$(cat /proc/1/comm)" = postgres && pg_isready -U postgres'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if ready.returncode == 0:
                break
            time.sleep(.25)
        else:
            raise RuntimeError('Isolated PG did not start')
        pg = subprocess.check_output(['docker', 'exec', name, 'psql', '-XAt', '-U', 'postgres', '-c', 'show server_version'], text=True).strip()
        if not pg.startswith('17.6'):
            raise ValueError('Exact PostgreSQL17.6 required')
        run('docker', 'exec', name, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-c',
            'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
        print(json.dumps({'server': pg, 'imageId': image['Id'], 'network': 'none', 'fixtureSchemaOnly': True}), flush=True)
        with tempfile.TemporaryDirectory(prefix='pdv-native-fixtures-') as directory:
            paths = []
            for filename in FILES:
                source = (ROOT / 'test' / filename).read_text()
                source = source.replace('"@electric-sql/pglite"', json.dumps((ROOT / 'scripts/pdv/native-fiscal/adapter.mjs').as_uri()))
                # Preserve the fixture assertions and migration bytes. Only imports
                # change, since generated test files live outside the repository.
                source = source.replace('"../src/', '"' + (ROOT / 'src').as_posix() + '/')
                path = pathlib.Path(directory) / filename
                path.write_text(source)
                paths.append(str(path))
            env = {**os.environ, 'PDV_NATIVE_TEST_CONTAINER': name}
            paths.append(str(ROOT / 'scripts/pdv/native-fiscal/extra.test.mjs'))
            run(args.node, '--import', str(pathlib.Path(args.tsx_loader).resolve()), '--test', '--test-concurrency=1', *paths, cwd=ROOT, env=env)
    finally:
        subprocess.run(['docker', 'rm', '--force', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == '__main__':
    main()

"""Transfer five reviewed final assets to an unpublished public-repository draft.

No building/signing, secret mutation, default-channel update or release publishing.
Only existing scoped credentials are passed to gh in the relevant subprocess.
"""
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

PRIVATE_REPO = 'BigCorps/MonitorIA'
PUBLIC_REPO = 'BigCorps/MonitorIA-Downloads'
REVIEWED_SOURCE = '9604c09cfee70d16557467a4b0f382105202f7d3'
REVIEWED_RUN = '40867815601'
FLAGS = ('productionReconciliationReady', 'defaultChannelUpdated', 'storeBlobUpdated', 'releasePublished')
README = '''# MonitorIA PDV — piloto diagnóstico Windows 1.0.6

Pacote exclusivo para teste autorizado. Ainda não comprova compra completa,
identificação exata de produtos ou conciliação automática homologada.
Baixe os cinco arquivos juntos. Em PowerShell, antes de instalar:

```powershell
.\\Verify-PdvPilotPackage.ps1 -PackageDirectory .
```

O comando apenas verifica o pacote. Não ignore falhas de assinatura, publicador,
integridade ou validade. A validade de sete dias limita a distribuição/verificação;
não desliga o programa já instalado. Depois de validar, execute o instalador.
Ele atualiza o único serviço da MonitorIA e preserva o pareamento existente.
Não desinstale a versão anterior para atualizar.

Após instalar:

```powershell
& "$env:ProgramFiles\\MonitorIA\\monitoria-agent.exe" pdv-pilot-info
& "$env:ProgramFiles\\MonitorIA\\monitoria-agent.exe" pdv-pilot-readiness
```

O backend autorizado e os vínculos de câmera, terminal e zona precisam estar
preparados. Estado local não comprova upload nem resultado no servidor.
O teste real deve registrar compras conhecidas e comparar evidências e vendas.
Este pacote não é uma atualização geral e não altera a Microsoft Store.
'''

def check(condition, message):
    if not condition:
        raise ValueError(message)

def gh(token, args, binary=False):
    check(bool(token), 'Required credential binding absent')
    env = {key: value for key, value in os.environ.items() if key not in ('PRIVATE_TOKEN', 'PUBLIC_TOKEN')}
    env['GH_TOKEN'] = token
    result = subprocess.run(['gh', *args], env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, check=False)
    check(result.returncode == 0, 'GitHub operation failed; no automatic rebuild or publication')
    return result.stdout if binary else json.loads(result.stdout)

def api(token, endpoint, binary=False):
    args = ['api', endpoint]
    if binary:
        args += ['-H', 'Accept: application/octet-stream']
    return gh(token, args, binary)

def asset_names(source):
    return {f'MonitorIA-PDV-Pilot-1.0.6-{source[:12]}.exe', 'pilot-manifest.json',
            'SHA256SUMS.txt', 'Verify-PdvPilotPackage.ps1', 'README.md'}

def asset_map(release, source):
    assets = release.get('assets', [])
    check(len(assets) == 5 and {a['name'] for a in assets} == asset_names(source),
          'Release asset whitelist differs from the reviewed five-file package')
    check(all(a.get('state') == 'uploaded' and re.fullmatch(r'sha256:[a-f0-9]{64}', a.get('digest', ''))
              for a in assets), 'Asset digest/state absent')
    check(all(isinstance(a.get('id'), int) and 0 < a.get('size', 0) <= 200 * 1024 * 1024
              for a in assets), 'Invalid asset size or identifier')
    return {a['name']: a for a in assets}

def validate_manifest(manifest, source, run_id, now):
    check(manifest.get('contractVersion') == 1 and manifest.get('version') == '1.0.6'
          and manifest.get('variant') == 'pdv-diagnostic-pilot', 'Wrong package contract')
    check(manifest.get('sourceCommit') == source and str(manifest.get('workflowRun')) == run_id,
          'Manifest does not belong to the reviewed build')
    check(all(manifest.get(f) is False for f in FLAGS), 'Unsafe package flags')
    check(manifest.get('filename') == f'MonitorIA-PDV-Pilot-1.0.6-{source[:12]}.exe'
          and re.fullmatch(r'[a-f0-9]{64}', manifest.get('sha256', '')), 'Wrong package filename/hash')
    check(re.search(r'(?:^|,\s*)(?:CN|O)=BIGCORPS TECNOLOGIA (?:LTA|LTDA)(?:,|$)',
                    manifest.get('signerSubject', '')) is not None, 'Unexpected reviewed publisher')
    generated = dt.datetime.fromisoformat(manifest['generatedAtUtc'].replace('Z', '+00:00'))
    expires = dt.datetime.fromisoformat(manifest['expiresAtUtc'].replace('Z', '+00:00'))
    check(generated.tzinfo is not None and expires.tzinfo is not None and
          generated <= now + dt.timedelta(minutes=5) and now < expires and
          dt.timedelta(0) < expires - generated <= dt.timedelta(days=7, minutes=15),
          'Invalid distribution window')

def download_assets(token, repo, assets, directory):
    for name, asset in assets.items():
        content = api(token, f'repos/{repo}/releases/assets/{asset["id"]}', True)
        check(len(content) == asset['size'] and 'sha256:' + hashlib.sha256(content).hexdigest() == asset['digest'],
              'Downloaded asset digest differs from GitHub metadata')
        (directory / name).write_bytes(content)

def main():
    source, run_id = os.environ.get('EXPECTED_SOURCE_SHA', ''), os.environ.get('SOURCE_RUN_ID', '')
    check(source == REVIEWED_SOURCE and run_id == REVIEWED_RUN and re.fullmatch(r'[0-9]+', run_id),
          'Unreviewed source or run; review and pin a new transfer before proceeding')
    private, public = os.environ.get('PRIVATE_TOKEN'), os.environ.get('PUBLIC_TOKEN')
    check(bool(private) and bool(public), 'Private read or Downloads publish binding absent')
    run = api(private, f'repos/{PRIVATE_REPO}/actions/runs/{run_id}')
    check(run.get('status') == 'completed' and run.get('conclusion') == 'success'
          and run.get('head_sha') == source and run.get('event') == 'workflow_dispatch'
          and run.get('head_branch') == 'feature/pdv-integration-agent'
          and run.get('path') == '.github/workflows/build-agent-v106-windows-pilot.yml',
          'Source workflow is not the exact successful reviewed Windows build')
    jobs = api(private, f'repos/{PRIVATE_REPO}/actions/runs/{run_id}/jobs?filter=latest&per_page=100')['jobs']
    windows = [job for job in jobs if job.get('name') == 'pdv-diagnostic-pilot / windows-pilot']
    check(len(windows) == 1 and windows[0].get('conclusion') == 'success',
          'Windows signature/upgrade job did not complete successfully')
    required_steps = {'Compile real Windows 1.0.6 binary', 'Run PDV regressions with the unchanged packaged FFmpeg',
                      'Verify signed 1.0.6 Core', 'Sign Inno 1.0.6 Setup and uninstaller with existing SSL.com gate',
                      'Upgrade genuine signed 1.0.5 to signed 1.0.6 and preserve local files',
                      'Preserve one signed package as private draft prerelease'}
    passed = {step['name'] for step in windows[0].get('steps', []) if step.get('conclusion') == 'success'}
    check(required_steps <= passed, 'Required Windows signature/upgrade gates were skipped or failed')
    tag = f'pdv-pilot-{source[:12]}-{run_id}'
    releases = api(private, f'repos/{PRIVATE_REPO}/releases?per_page=100')
    candidates = [r for r in releases if r.get('tag_name') == tag]
    check(len(candidates) == 1, 'Expected private draft not found unambiguously')
    release = api(private, f'repos/{PRIVATE_REPO}/releases/{candidates[0]["id"]}')
    check(release.get('draft') is True and release.get('prerelease') is True
          and release.get('target_commitish') == source, 'Source is not the reviewed private draft')
    source_assets = asset_map(release, source)
    existing = api(public, f'repos/{PUBLIC_REPO}/releases?per_page=100')
    check(not any(r.get('tag_name') == tag for r in existing),
          'Target already exists; inspect it without overwriting or recompiling')
    with tempfile.TemporaryDirectory(prefix='pdv-transfer-') as temp:
        folder = Path(temp)
        download_assets(private, PRIVATE_REPO, source_assets, folder)
        manifest = json.loads((folder / 'pilot-manifest.json').read_text(encoding='utf-8-sig'))
        validate_manifest(manifest, source, run_id, dt.datetime.now(dt.timezone.utc))
        check(hashlib.sha256((folder / manifest['filename']).read_bytes()).hexdigest() == manifest['sha256'],
              'Manifest/setup hash mismatch')
        check((folder / 'SHA256SUMS.txt').read_text().strip() == f'{manifest["sha256"]}  {manifest["filename"]}',
              'Checksum file differs from manifest')
        canonical = api(private, f'repos/{PRIVATE_REPO}/contents/scripts/verify-pdv-pilot-package.ps1?ref={source}')
        verifier = base64.b64decode(canonical['content']).replace(b'\r\n', b'\n')
        check((folder / 'Verify-PdvPilotPackage.ps1').read_bytes().replace(b'\r\n', b'\n') == verifier,
              'Verifier is not from the reviewed source commit')
        (folder / 'README.md').write_text(README, encoding='utf-8')
        local = {name: hashlib.sha256((folder / name).read_bytes()).hexdigest() for name in asset_names(source)}
        notes = folder / 'notes.txt'
        notes.write_text('Diagnostic pilot for authorized testing only. Automatic purchase reconciliation is not homologated. '
                         f'Source: {source}. Build: {run_id}. No official Agent/Store channel change.', encoding='utf-8')
        gh(public, ['release', 'create', tag, '--repo', PUBLIC_REPO, '--target', 'main', '--draft', '--prerelease',
                    '--title', f'MonitorIA PDV diagnostic pilot {source[:12]}', '--notes-file', str(notes),
                    *[str(folder / name) for name in sorted(asset_names(source))]], True)
        uploaded = [r for r in api(public, f'repos/{PUBLIC_REPO}/releases?per_page=100') if r.get('tag_name') == tag]
        check(len(uploaded) == 1, 'Uploaded draft not found unambiguously')
        result = api(public, f'repos/{PUBLIC_REPO}/releases/{uploaded[0]["id"]}')
        check(result.get('draft') is True and result.get('prerelease') is True, 'Target unexpectedly published')
        public_assets = asset_map(result, source)
        check(all(a['digest'] == 'sha256:' + local[n] for n, a in public_assets.items()), 'Public asset digests mismatch')
        verified = folder / 'roundtrip'
        verified.mkdir()
        download_assets(public, PUBLIC_REPO, public_assets, verified)
        summary = f'Unpublished Downloads draft verified: {result["html_url"]}; SHA-256 {manifest["sha256"]}\n'
        print(summary)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as output:
                output.write(summary)

if __name__ == '__main__':
    main()

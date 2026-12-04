import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/stage-vip-mosaic-private-draft.sh'
EXE = 'MonitorIA-VIP-Setup.exe'
ASSETS = ['RELEASE-MANIFEST.json', 'SHA256SUMS.txt', EXE]
FAKE = r'''#!/usr/bin/env python3
import hashlib, json, os, pathlib, sys
args = sys.argv[1:]
repo = 'BigCorps/MonitorIA'
api = f'repos/{repo}'
state = pathlib.Path(os.environ['QA_STATE'])
draft = json.loads(state.read_text()) if state.exists() else {}
case = os.environ.get('QA_CASE')
if pathlib.Path(sys.argv[0]).name == 'curl':
    assert args[0] == '--disable' and not any('authorization' in a.lower() for a in args)
    accept = args[args.index('--header') + 1].split(': ')[1]
    url = args[-1]
    if url.startswith('https://uploads.github.com/'):
        assert args[1:3] == ['--config', '-'] and '--location' not in args
        assert sys.stdin.read().strip() == 'header = "Authorization: Bearer ghs_fixture.head_tail-signature"'
        name = url.split('?name=')[1]
        assert url == f'https://uploads.github.com/{api}/releases/5/assets?name={name}'
        assert draft['draft'] and not any(item['name'] == name for item in draft['assets'])
        assert args[args.index('--data-binary') + 1] == '@' + name
        if case == 'starter' and not state.with_suffix('.starter').exists():
            state.with_suffix('.starter').touch()
            draft['assets'].append(dict(id=10, name=name, state='starter', size=0))
            state.write_text(json.dumps(draft))
            sys.exit(1)
        digest = hashlib.sha256(pathlib.Path(name).read_bytes()).hexdigest() if case != 'digest' else 'f' * 64
        draft['assets'].append(dict(id=10 + len(draft['assets']), name=name, state='uploaded', digest=f'sha256:{digest}'))
        state.write_text(json.dumps(draft))
        if case == 'lost': sys.exit(1)
    else:
        assert url.startswith('https://api.github.com/' + api) and '--config' not in args
        if '/assets/' in url:
            assert accept in ('application/vnd.github+json', 'application/octet-stream')
            with state.with_suffix('.accept').open('a') as report:
                report.write(accept + '\n')
        else:
            assert accept == 'application/vnd.github+json'
        print('415' if url.endswith('/releases/5') and case == '415' else '404', end='')
elif args == ['api', api]:
    print(json.dumps({'private': case != 'public', 'full_name': repo, 'default_branch': 'main'}))
elif args == ['api', api + '/releases/5']:
    print(json.dumps(draft))
elif args[:4] == ['api', '--method', 'POST', api + '/releases']:
    assert not draft and 'draft=true' in args and 'prerelease=true' in args
    params = dict(a.split('=', 1) for a in args[4:] if '=' in a)
    draft = dict(id=5, draft=case != 'published', prerelease=True, published_at=None, tag_name=params['tag_name'],
                 target_commitish=params['target_commitish'] if case != 'source' else 'f' * 40,
                 body=params['body'], html_url=f'https://github.com/{repo}/releases/untagged-test', assets=[])
    state.write_text(json.dumps(draft))
    print(json.dumps(draft))
elif args == ['api', '--method', 'DELETE', api + '/releases/assets/10']:
    assert case == 'starter' and draft['draft'] and len(draft['assets']) == 1
    assert draft['assets'][0]['state'] == 'starter' and draft['assets'][0]['size'] == 0
    draft['assets'] = []
    state.write_text(json.dumps(draft))
elif args[:2] == ['api', api + '/releases/assets/12']:
    assert args[2:] == ['-H', 'Accept: application/octet-stream']
    assert draft['assets'][2]['name'] == 'MonitorIA-VIP-Setup.exe'
    sys.stdout.buffer.write(b'wrong' if case == 'changed' else pathlib.Path(draft['assets'][2]['name']).read_bytes())
else:
    sys.exit('unexpected call')
'''


class PrivateDraftTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        subprocess.run(['git', 'init', '-q', self.root], check=True)
        subprocess.run(['git', '-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid',
                        '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'QA'], cwd=self.root, check=True)
        sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=self.root, text=True).strip()
        for name in ('gh', 'curl'):
            (self.root / name).write_text(FAKE)
            (self.root / name).chmod(0o755)
        (self.root / 'installer').mkdir()
        (self.root / 'installer/monitoria-vip-mosaic.iss').write_text('AppVersion=1.2.3-rc.4\n')
        self.output = self.root / 'output'
        self.output.mkdir()
        payload = b'qualification fixture'
        (self.output / EXE).write_bytes(payload)
        digest = hashlib.sha256(payload).hexdigest()
        (self.output / ASSETS[0]).write_text(json.dumps(dict(
            version='1.2.3-rc.4', sourceCommit=sha, runId='5', runAttempt='1', file=EXE, sha256=digest,
            dependenciesManifestSha256='a' * 64, authenticode='NotSigned')))
        (self.output / ASSETS[1]).write_bytes(f'{digest}  {EXE}\r\n'.encode())
        (self.output / 'unrelated-log.txt').write_text('never uploaded')
        self.state = self.root / 'state.json'
        self.summary = self.root / 'summary.md'
        self.env = os.environ | dict(PATH=f'{self.root}{os.pathsep}{os.environ["PATH"]}',
            GITHUB_REPOSITORY='BigCorps/MonitorIA', GITHUB_EVENT_NAME='workflow_dispatch',
            GITHUB_REF='refs/heads/main', GITHUB_ACTOR='BigCorps', GITHUB_TRIGGERING_ACTOR='BigCorps',
            GITHUB_ACTIONS='true', GITHUB_SHA=sha, GITHUB_RUN_ID='5', GITHUB_RUN_ATTEMPT='1', GITHUB_STEP_SUMMARY=str(self.summary),
            GH_TOKEN='ghs_fixture.head_tail-signature', QA_STATE=str(self.state), GITHUB_ENV=str(self.root / 'github.env'))

    def stage(self, case='', mode='stage', **env):
        environment = self.env | dict(QA_CASE=case) | env
        if mode == 'stage':
            if not Path(environment['QA_STATE']).exists():
                preflight = self.stage(case, 'preflight', **env)
                if preflight.returncode:
                    return preflight
            environment.update(VIP_PRIVATE_DRAFT_ID='5')
        return subprocess.run(['bash', SCRIPT, mode, self.output], cwd=self.root,
                              env=environment, capture_output=True, text=True)

    def test_private_draft_exact_assets_and_lost_upload_receipts(self):
        result = self.stage('lost')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([a['name'] for a in json.loads(self.state.read_text())['assets']], ASSETS)
        self.assertEqual(len(self.state.with_suffix('.accept').read_text().splitlines()), 6)
        self.assertIn('Baixar o instalador no Draft privado', self.summary.read_text())
        self.assertEqual(self.stage().returncode, 0)

    def test_preflight_rejects_public_repo_and_reserves_an_empty_private_draft(self):
        self.assertNotEqual(self.stage('public').returncode, 0)
        self.assertNotEqual(self.stage(GITHUB_REF='refs/heads/untrusted').returncode, 0)
        self.assertNotEqual(self.stage(GH_TOKEN='fixture\nheader = "Injected: value"').returncode, 0)
        self.assertFalse(self.state.exists())
        self.assertEqual(self.stage(mode='preflight').returncode, 0)
        self.assertEqual(json.loads(self.state.read_text())['assets'], [])
        self.assertEqual((self.root / 'github.env').read_text().strip(), 'VIP_PRIVATE_DRAFT_ID=5')

    def test_recovers_empty_asset_only_in_current_draft(self):
        result = self.stage('starter')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([a['name'] for a in json.loads(self.state.read_text())['assets']], ASSETS)

    def test_new_attempt_preserves_previous_draft(self):
        self.assertEqual(self.stage().returncode, 0)
        previous = self.state.read_bytes()
        new = self.root / 'new.json'
        manifest_path = self.output / ASSETS[0]
        manifest = json.loads(manifest_path.read_text())
        manifest['runAttempt'] = '2'
        manifest_path.write_text(json.dumps(manifest))
        result = self.stage(GITHUB_RUN_ATTEMPT='2', QA_STATE=str(new))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.state.read_bytes(), previous)
        self.assertNotEqual(json.loads(previous)['tag_name'], json.loads(new.read_text())['tag_name'])

    def test_415_is_a_failure_before_upload(self):
        self.assertNotEqual(self.stage('415').returncode, 0)
        self.assertEqual(json.loads(self.state.read_text())['assets'], [])

    def test_source_and_publication_state_are_verified(self):
        for case in ('published', 'source'):
            with self.subTest(case=case):
                self.assertNotEqual(self.stage(case).returncode, 0)
                self.assertEqual(json.loads(self.state.read_text())['assets'], [])
                self.state.unlink()

    def test_invalid_digests_block_the_download_link(self):
        for case in ('digest', 'changed'):
            with self.subTest(case=case):
                self.assertNotEqual(self.stage(case).returncode, 0)
                self.assertFalse(self.summary.exists())
                self.state.unlink()

    def test_changed_local_payload_never_uploads_to_draft(self):
        (self.output / EXE).write_bytes(b'tampered')
        self.assertNotEqual(self.stage().returncode, 0)
        self.assertEqual(json.loads(self.state.read_text())['assets'], [])


if __name__ == '__main__':
    unittest.main()

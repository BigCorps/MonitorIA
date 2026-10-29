import datetime as dt
import importlib.util
import pathlib
import unittest
import yaml

spec=importlib.util.spec_from_file_location('transfer', pathlib.Path('scripts/pdv-pilot-transfer.py'))
transfer=importlib.util.module_from_spec(spec)
spec.loader.exec_module(transfer)

class TransferTest(unittest.TestCase):
    def manifest(self):
        now=dt.datetime.now(dt.timezone.utc)
        return dict(contractVersion=1,version='1.0.6',variant='pdv-diagnostic-pilot',
                    sourceCommit=transfer.REVIEWED_SOURCE,workflowRun=transfer.REVIEWED_RUN,
                    filename=f'MonitorIA-PDV-Pilot-1.0.6-{transfer.REVIEWED_SOURCE[:12]}.exe',
                    sha256='a'*64,signerSubject='CN=BIGCORPS TECNOLOGIA LTDA, C=BR',
                    generatedAtUtc=now.isoformat(),expiresAtUtc=(now+dt.timedelta(days=7)).isoformat(),
                    **{f:False for f in transfer.FLAGS})
    def validate(self, manifest):
        return transfer.validate_manifest(manifest,transfer.REVIEWED_SOURCE,transfer.REVIEWED_RUN,dt.datetime.now(dt.timezone.utc))
    def test_reviewed_contract(self):
        self.validate(self.manifest())
    def test_unsafe_flags_source_and_expiry_rejected(self):
        for change in [dict(productionReconciliationReady=True),dict(releasePublished=0),dict(sourceCommit='f'*40),dict(filename='../x.exe'),dict(workflowRun='1'),dict(expiresAtUtc='2020-01-01T00:00:00Z'),dict(signerSubject='CN=Other')]:
            with self.subTest(change=change),self.assertRaises(ValueError): self.validate({**self.manifest(),**change})
    def test_exact_asset_whitelist_and_digests(self):
        assets=[dict(name=n,id=i+1,size=50,state='uploaded',digest='sha256:'+'a'*64) for i,n in enumerate(transfer.asset_names(transfer.REVIEWED_SOURCE))]
        self.assertEqual(len(transfer.asset_map(dict(assets=assets),transfer.REVIEWED_SOURCE)),5)
        for bad in [assets[:-1],assets+[dict(name='private-source.zip',id=7,size=50,state='uploaded',digest='sha256:'+'a'*64)]]:
            with self.assertRaises(ValueError): transfer.asset_map(dict(assets=bad),transfer.REVIEWED_SOURCE)
    def test_workflow_is_guarded_manual_transfer_only(self):
        text=pathlib.Path('.github/workflows/publish-agent-v105-public-downloads.yml').read_text()
        workflow=yaml.load(text,Loader=yaml.BaseLoader)
        self.assertEqual(list(workflow['on']),['workflow_dispatch'])
        self.assertIn("refs/heads/work/pdv-pilot-transfer",workflow['jobs']['transfer']['if'])
        self.assertEqual(workflow['permissions'],{'contents':'read','actions':'read'})
        self.assertEqual(workflow['jobs']['transfer']['permissions'],{'contents':'write','actions':'read'})
        for forbidden in ['actions/upload-artifact','actions/cache','npm ci','setup-bun','esigner-codesign']:
            self.assertNotIn(forbidden,text)
    def test_draft_only_code_and_clean_public_readme(self):
        text=pathlib.Path('scripts/pdv-pilot-transfer.py').read_text()
        self.assertIn("'--draft', '--prerelease'",text)
        self.assertNotIn('release edit',text)
        self.assertNotIn('draft=false',text)
        self.assertIn('releases/assets/',text)
        self.assertIn("run.get('conclusion') == 'success'",text)
        self.assertNotIn('rtsp',transfer.README.lower())
        self.assertNotIn('secrets.',transfer.README)
        self.assertIn('não comprova',transfer.README)

if __name__=='__main__':unittest.main()

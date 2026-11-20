import base64, contextlib, hashlib, importlib.util, io, json, os, pathlib, subprocess, tempfile, unittest, zipfile
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('preview',pathlib.Path(__file__).with_name('downloads-preview.py'));p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
class Preview(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name);self.sha='a'*40;self.fp='b'*64
  self.env=patch.dict(os.environ,{'RUNNER_TEMP':self.tmp.name,'MONITORIA_SOURCE_SHA':self.sha,'EXPECTED_CERT_SHA256':self.fp,'EXPECTED_VERSION_CODE':'1','GITHUB_RUN_ID':'1234','GITHUB_SHA':'c'*40,'GITHUB_REPOSITORY':p.DEST,'GITHUB_EVENT_NAME':'workflow_dispatch','GITHUB_REF':'refs/heads/main','SOURCE_TOKEN':'synthetic-source-token','PUBLIC_TOKEN':'synthetic-public-token'},clear=True);self.env.start();self.addCleanup(self.env.stop)
  self.h=patch.object(p,'head',return_value=self.sha);self.h.start();self.addCleanup(self.h.stop)
  self.apk=self.root/'signed.apk'
  with zipfile.ZipFile(self.apk,'w') as z:z.writestr('classes.dex',b'synthetic-dex');z.writestr('AndroidManifest.xml',b'synthetic-manifest')
  sdk=self.root/'sdk/build-tools/35.0.0';sdk.mkdir(parents=True);(sdk/'apksigner').touch();(sdk/'zipalign').touch();os.environ['ANDROID_HOME']=str(self.root/'sdk')
  self.report={'sourceCommit':self.sha,'package':p.PACKAGE,'versionCode':1,'versionName':'0.1.0-private','certificateSha256':self.fp,'sha256':p.digest(self.apk),'privateUnapprovedField':'must-not-publish'}
  self.tests={'ciDriverUnit':41,'jvm':54,'nodeInteropAndAuth':22,'postgres17_6Synthetic':44,'android13Synthetic':29,'releaseLicenses':21}
 def packaged(self):return p.package(self.apk,self.report,self.tests)
 def test_manifest_whitelist_and_three_assets(self):
  m=self.packaged();self.assertNotIn('privateUnapprovedField',m);self.assertFalse(m['physicalSK210Validated']);self.assertFalse(m['changesProductionConfiguration']);self.assertEqual(len(p.inventory(p.out_dir(),m)),3)
 def test_wrong_package_rejected(self):
  self.report['package']='cam.monitoria.twa'
  with self.assertRaises(p.GateError):self.packaged()
 def test_wrong_certificate_rejected(self):
  self.report['certificateSha256']='d'*64
  with self.assertRaises(p.GateError):self.packaged()
 def test_wrong_source_rejected(self):
  self.report['sourceCommit']='e'*40
  with self.assertRaises(p.GateError):self.packaged()
 def test_wrong_version_code_rejected(self):
  self.report['versionCode']=2
  with self.assertRaises(p.GateError):self.packaged()
 def test_tampered_apk_rejected(self):
  self.apk.write_bytes(b'tampered')
  with self.assertRaises(p.GateError):self.packaged()
 def test_path_in_version_rejected(self):
  self.report['versionName']='../source'
  with self.assertRaises(p.GateError):self.packaged()
 def test_source_file_in_apk_rejected(self):
  with zipfile.ZipFile(self.apk,'a') as z:z.writestr('assets/private.kt','synthetic')
  self.report['sha256']=p.digest(self.apk)
  with self.assertRaises(p.GateError):self.packaged()
 def test_signing_material_in_apk_rejected(self):
  with zipfile.ZipFile(self.apk,'a') as z:z.writestr('assets/signing.p12','synthetic')
  self.report['sha256']=p.digest(self.apk)
  with self.assertRaises(p.GateError):self.packaged()
 def test_extra_file_never_uploaded(self):
  m=self.packaged();(p.out_dir()/'private.log').write_text('synthetic')
  with self.assertRaises(p.GateError):p.inventory(p.out_dir(),m)
 def test_symlink_never_uploaded(self):
  m=self.packaged();apk=p.out_dir()/m['filename'];apk.unlink();apk.symlink_to(self.apk)
  with self.assertRaises(p.GateError):p.inventory(p.out_dir(),m)
 def test_checksums_tampering_rejected(self):
  m=self.packaged();(p.out_dir()/'SHA256SUMS.txt').write_text('wrong')
  with self.assertRaises(p.GateError):p.inventory(p.out_dir(),m)
 def prior(self,cert=None,version=1,source=None):
  m={'contractVersion':1,'channel':'android-sk210-preview','package':p.PACKAGE,'certificateSha256':cert or self.fp,'versionCode':version,'sourceCommit':source or 'd'*40,'sha256':'e'*64}
  releases=[{'assets':[{'id':1,'name':'old.apk','digest':'sha256:'+'e'*64},{'id':2,'name':'android-preview-manifest.json'}]}]
  return releases,lambda _:m
 def test_existing_signer_preserved(self):
  releases,fetch=self.prior();p.baseline(releases,self.fp,2,self.sha,fetch)
 def test_signer_change_rejected_before_build(self):
  releases,fetch=self.prior(cert='f'*64)
  with self.assertRaises(p.GateError):p.baseline(releases,self.fp,2,self.sha,fetch)
 def test_same_version_rejected_before_build(self):
  releases,fetch=self.prior()
  with self.assertRaises(p.GateError):p.baseline(releases,self.fp,1,self.sha,fetch)
 def test_same_source_reused_not_rebuilt(self):
  releases,fetch=self.prior(source=self.sha)
  with self.assertRaises(p.GateError):p.baseline(releases,self.fp,2,self.sha,fetch)
 def test_unknown_existing_android_apk_blocks(self):
  with self.assertRaises(p.GateError):p.baseline([{'assets':[{'name':'legacy.apk'}]}],self.fp,2,self.sha,lambda _:None)
 def test_private_access_tokens_not_forwarded_to_upload(self):
  os.environ[p.SECRETS[0]]='synthetic-signing-material';env=p.public_env()
  self.assertNotIn('SOURCE_TOKEN',env);self.assertNotIn('PUBLIC_TOKEN',env);self.assertNotIn(p.SECRETS[0],env);self.assertEqual(env['GH_TOKEN'],'synthetic-public-token')
 def test_no_private_exception_text_in_public_console(self):
  stderr=io.StringIO()
  for exception in (RuntimeError('PRIVATE_CODE_LINE_OR_SECRET'),p.GateError('PRIVATE_CODE_LINE_OR_SECRET')):
   with patch.object(p,'validate',side_effect=exception),contextlib.redirect_stderr(stderr):self.assertEqual(p.main(['validate']),1)
  self.assertNotIn('PRIVATE_CODE_LINE_OR_SECRET',stderr.getvalue())
 def test_no_mutable_source(self):
  self.h.stop();os.environ['MONITORIA_SOURCE_SHA']='main'
  with self.assertRaises(p.GateError):p.head()
 def test_api_credentials_separated(self):
  fake=subprocess.CompletedProcess([],0,b'{"private":true}',b'')
  with patch.object(p.subprocess,'run',return_value=fake) as call:p.api(p.SOURCE,token='synthetic-read-only')
  env=call.call_args.kwargs['env'];self.assertNotIn('SOURCE_TOKEN',env);self.assertNotIn('PUBLIC_TOKEN',env);self.assertEqual(env['GH_TOKEN'],'synthetic-read-only')
 def test_api_repository_allowlist(self):
  with self.assertRaises(p.GateError):p.api('Other/Repo')
 def test_public_source_stops_before_build(self):
  with patch.object(p,'api',return_value={'private':False}) as api,patch.object(p,'run') as run:
   with self.assertRaises(p.GateError):p.preflight()
  self.assertEqual(api.call_count,1);run.assert_not_called()
 def reports(self):
  app=self.root/'appfixture';reports=app/'app/build/test-results/testDebugUnitTest';reports.mkdir(parents=True)
  (reports/'TEST-Core.xml').write_text('<testsuite tests="54" failures="0" errors="0" skipped="0"/>')
  reports=app/'app/build/reports/instrumented';reports.mkdir(parents=True)
  for name,n in [('permission-denied',1),('device',24),('remote-support',1),('upgrade-seed',1),('upgrade-verify',1),('boot',1)]: (reports/(name+'.txt')).write_text(f'OK ({n} tests)')
  (p.private_dir()/'preview-driver-tests.log').write_text('Ran 41 tests in 1s\n\nOK\n')
  (p.private_dir()/'node-interop.log').write_text('# tests 22\n# pass 22\n# fail 0\n# skipped 0\n')
  (p.private_dir()/'postgres.log').write_text('Ran 27 tests in 1s\n\nOK\n')
  (p.private_dir()/'postgres-pdv.log').write_text('Ran 17 tests in 1s\n\nOK\n')
  (p.private_dir()/'licenses.log').write_text('21 release dependencies inventoried; 0 need license review')
  return app
 def test_all_synthetic_gates_required(self):
  app=self.reports()
  with patch.object(p,'APP',app):self.assertEqual(p.summary(),self.tests)
  (p.private_dir()/'postgres-pdv.log').unlink()
  with patch.object(p,'APP',app),self.assertRaises(FileNotFoundError):p.summary()
 def test_missing_reboot_report_blocks_release(self):
  app=self.reports();(app/'app/build/reports/instrumented/boot.txt').unlink()
  with patch.object(p,'APP',app),self.assertRaises(FileNotFoundError):p.summary()
 def test_instrumentation_crash_blocks_release(self):
  app=self.reports();(app/'app/build/reports/instrumented/boot.txt').write_text('OK (1 test)\nProcess crashed')
  with patch.object(p,'APP',app),self.assertRaises(p.GateError):p.summary()
 def test_pg_skips_cannot_be_reported_as_success(self):
  app=self.reports();(p.private_dir()/'postgres.log').write_text('Ran 27 tests\nOK (skipped=1)')
  with patch.object(p,'APP',app),self.assertRaises(p.GateError):p.summary()
 def test_signing_copy_removed_even_on_failure(self):
  for name in p.SECRETS:os.environ[name]='synthetic-only'
  os.environ[p.SECRETS[0]]=base64.b64encode(b'not-a-real-keystore').decode()
  app=self.root/'sign-fixture';release=app/'app/build/outputs/apk/release';release.mkdir(parents=True);(release/'app-release-unsigned.apk').write_bytes(self.apk.read_bytes())
  def failed(stage,args,**kw):
   self.assertTrue((p.private_dir()/'persistent-signing.p12').exists());self.assertNotIn(p.SECRETS[0],kw['env']);raise p.GateError('synthetic failure')
  with patch.object(p,'APP',app),patch.object(p,'summary',return_value=self.tests),patch.object(p,'run',side_effect=failed):
   with self.assertRaises(p.GateError):p.sign()
  self.assertFalse((p.private_dir()/'persistent-signing.p12').exists())
 def publication_fixture(self,tamper=False):
  m=self.packaged();assets=[];calls=[];uploads=[];published=[False]
  def api(repo,path='',token=None,method='GET',body=None):
   calls.append((repo,path,method,body))
   if repo==p.SOURCE:return {'private':True}
   if not path:return {'private':False}
   if path=='releases/latest':return {'tag_name':'agent-v1.0.6'}
   if path.startswith('releases?'):return []
   if path=='git/refs':return {'ref':body['ref']}
   if path.startswith('git/ref/tags/'):return {'object':{'sha':'c'*40}}
   if method=='POST':return {'id':123,'html_url':'https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/android-preview'}
   if method=='PATCH':published[0]=True;return {'draft':False,'prerelease':True}
   return {'id':123,'draft':not published[0],'prerelease':True,'assets':assets,'html_url':'https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/android-preview'}
  def run(stage,args,cwd=None,**kw):
   if stage=='publish-signature-verify':(pathlib.Path(args[2]).parent/'VERIFIED-RELEASE.json').write_text(json.dumps(self.report))
   else:
    file=pathlib.Path(args[4]);uploads.append(file.name);assets.append({'id':len(assets)+1,'name':file.name,'browser_download_url':'https://github.com/BigCorps/MonitorIA-Downloads/releases/download/android-preview/'+file.name,'size':file.stat().st_size,'digest':'sha256:'+p.digest(file)})
  def fetch(asset,folder,repo=p.DEST):
   file=folder/asset['name'];file.write_bytes(b'tampered' if tamper else (p.out_dir()/asset['name']).read_bytes());return file
  return api,run,fetch,calls,uploads
 def test_publication_is_three_assets_and_never_default(self):
  api,run,fetch,calls,uploads=self.publication_fixture()
  with patch.object(p,'api',side_effect=api),patch.object(p,'run',side_effect=run),patch.object(p,'fetch_asset',side_effect=fetch),patch.object(p,'summary',return_value=self.tests),contextlib.redirect_stdout(io.StringIO()):p.publish()
  self.assertEqual(set(uploads),{self.report['versionName'] and f'MonitorIA-Android-Preview-{self.report["versionName"]}-{self.sha[:12]}.apk','android-preview-manifest.json','SHA256SUMS.txt'})
  bodies=[c[3] for c in calls if c[2] in ('POST','PATCH') and c[1].startswith('releases')]
  self.assertTrue(all(b['prerelease'] is True and b['make_latest']=='false' for b in bodies));self.assertEqual(bodies[0]['target_commitish'],'c'*40)
 def test_corrupt_roundtrip_never_publishes_draft(self):
  api,run,fetch,calls,uploads=self.publication_fixture(tamper=True)
  with patch.object(p,'api',side_effect=api),patch.object(p,'run',side_effect=run),patch.object(p,'fetch_asset',side_effect=fetch),patch.object(p,'summary',return_value=self.tests),self.assertRaises(p.GateError):p.publish()
  self.assertFalse(any(c[2]=='PATCH' for c in calls))
 def test_non_manual_context_never_uses_credentials(self):
  os.environ['GITHUB_EVENT_NAME']='push'
  with patch.object(p,'api') as api,self.assertRaises(p.GateError):p.preflight()
  api.assert_not_called()
 def test_extra_manifest_field_never_published(self):
  m=self.packaged();m['privateRuntimeConfig']='synthetic-sensitive-config'
  with self.assertRaises(p.GateError):p.inventory(p.out_dir(),m)
 def test_child_cannot_write_github_summary_or_inherit_commands(self):
  os.environ['GITHUB_STEP_SUMMARY']='synthetic-summary';os.environ['GITHUB_ENV']='synthetic-commandfile'
  with patch.object(p.subprocess,'run',return_value=subprocess.CompletedProcess([],0)) as call:p.run('synthetic',['true'])
  self.assertNotIn('GITHUB_STEP_SUMMARY',call.call_args.kwargs['env']);self.assertNotIn('GITHUB_ENV',call.call_args.kwargs['env'])
 def test_only_sdk_signer_receives_passwords_never_gradle(self):
  for name in p.SECRETS:os.environ[name]='synthetic-only'
  os.environ[p.SECRETS[0]]=base64.b64encode(b'not-a-real-keystore').decode()
  app=self.root/'sign-success';release=app/'app/build/outputs/apk/release';release.mkdir(parents=True);(release/'app-release-unsigned.apk').write_bytes(self.apk.read_bytes());stages=[]
  def run(stage,args,cwd=None,env=None):
   stages.append((stage,args));self.assertNotIn(p.SECRETS[0],env);self.assertNotIn('SOURCE_TOKEN',env);self.assertNotIn('PUBLIC_TOKEN',env)
   if stage=='release-sign':
    self.assertIn('apksigner',args[0]);self.assertIn('MONITORIA_ANDROID_STORE_PASSWORD',env);self.assertIn('MONITORIA_ANDROID_KEY_PASSWORD',env);(release/'app-release.apk').write_bytes(self.apk.read_bytes())
   elif stage=='release-verify':
    self.assertNotIn('MONITORIA_ANDROID_STORE_PASSWORD',env);(release/'VERIFIED-RELEASE.json').write_text(json.dumps(self.report))
   else:self.assertNotIn('MONITORIA_ANDROID_STORE_PASSWORD',env)
  with patch.object(p,'APP',app),patch.object(p,'summary',return_value=self.tests),patch.object(p,'run',side_effect=run):p.sign()
  self.assertFalse((p.private_dir()/'persistent-signing.p12').exists());self.assertFalse(any('gradlew' in str(args) or 'keytool' in str(args) for _,args in stages))
 def test_failed_node_gate_reports_only_counts(self):
  app=self.reports();(p.private_dir()/'node-interop.log').write_text('# tests 7\n# pass 7\n# fail 0\n# skipped 0\nPRIVATE_TEXT_DO_NOT_PUBLISH')
  with patch.object(p,'APP',app),self.assertRaises(p.GateError):p.summary()
  data=json.loads((self.root/'android-preview-status.json').read_text());self.assertEqual(data['gate'],'node');self.assertEqual(data['observed'],7);self.assertNotIn('PRIVATE_TEXT',json.dumps(data))
 def test_failed_license_count_is_visible_without_dependencies(self):
  app=self.reports();(p.private_dir()/'licenses.log').write_text('22 release dependencies inventoried; 0 need license review\nPRIVATE_MODULE_NAME')
  with patch.object(p,'APP',app),self.assertRaises(p.GateError):p.summary()
  data=json.loads((self.root/'android-preview-status.json').read_text());self.assertEqual(data['gate'],'licenses');self.assertEqual(data['observed'],22);self.assertNotIn('PRIVATE_MODULE',json.dumps(data))
 def test_failed_android_count_does_not_publish_test_output(self):
  app=self.reports();(app/'app/build/reports/instrumented/device.txt').write_text('PRIVATE_ASSERTION\nFAILURES!!!')
  with patch.object(p,'APP',app),self.assertRaises(p.GateError):p.summary()
  data=json.loads((self.root/'android-preview-status.json').read_text());self.assertEqual(data['gate'],'android_device');self.assertIsNone(data['observed']);self.assertNotIn('PRIVATE_ASSERTION',json.dumps(data))
 def test_checkpoint_rejects_arbitrary_text(self):
  for gate,facts in [('secret-token',{}),('sign',{'observed':'PRIVATE_VALUE'}),('sign',{'password':1})]:
   with self.assertRaises(p.GateError):p.checkpoint(gate,**facts)
 def test_unknown_error_never_written_to_status(self):
  p.checkpoint('verify')
  with patch.object(p,'validate',side_effect=RuntimeError('PRIVATE_FAILURE')),contextlib.redirect_stderr(io.StringIO()):self.assertEqual(p.main(['validate']),1)
  data=json.loads((self.root/'android-preview-status.json').read_text());self.assertEqual(data,{'gate':'verify','state':'failed'});self.assertNotIn('PRIVATE_FAILURE',json.dumps(data))
  with contextlib.redirect_stdout(io.StringIO()) as out:p.status()
  self.assertEqual(json.loads(out.getvalue()),data)
 def test_untrusted_status_is_replaced_by_safe_unknown(self):
  target=self.root/'android-preview-status.json';target.write_text('{"gate":"PRIVATE_GATE","password":"PRIVATE_VALUE"}')
  p.failed_checkpoint();self.assertEqual(json.loads(target.read_text()),{'gate':'unknown','state':'failed'})
  target.write_text('{"gate":"PRIVATE_GATE","password":"PRIVATE_VALUE"}')
  with contextlib.redirect_stdout(io.StringIO()) as out:p.status()
  self.assertEqual(json.loads(out.getvalue()),{'gate':'unknown','state':'unavailable'})
 def test_signing_substage_is_recorded_without_signing_secret(self):
  for name in p.SECRETS:os.environ[name]='synthetic-only'
  os.environ[p.SECRETS[0]]=base64.b64encode(b'not-a-real-keystore').decode()
  app=self.root/'sign-status';release=app/'app/build/outputs/apk/release';release.mkdir(parents=True);(release/'app-release-unsigned.apk').write_bytes(self.apk.read_bytes())
  with patch.object(p,'APP',app),patch.object(p,'summary',return_value=self.tests),patch.object(p,'run',side_effect=p.GateError('release-align')),self.assertRaises(p.GateError):p.sign()
  data=json.loads((self.root/'android-preview-status.json').read_text());self.assertEqual(data['gate'],'zipalign');self.assertNotIn('synthetic-only',json.dumps(data))
if __name__=='__main__':unittest.main()

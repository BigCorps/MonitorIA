import importlib.util,pathlib,tempfile,json,hashlib,unittest,os
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('publisher',pathlib.Path(__file__).with_name('private-release.py'));p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
class PrivateRelease(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.apk=pathlib.Path(self.temp.name)/'app-release.apk';self.apk.write_bytes(b'synthetic-verified-apk');self.sha='a'*40
  self.report={'sourceCommit':self.sha,'package':'cam.monitoria.agent.privatepilot','sha256':hashlib.sha256(self.apk.read_bytes()).hexdigest(),'certificateSha256':'b'*64,'versionCode':1,'versionName':'0.1.0-private'};self.save()
  self.release={'id':1,'tag_name':'android-private-1-'+self.sha,'target_commitish':self.sha,'draft':True,'html_url':'https://github.com/BigCorps/MonitorIA/releases/tag/private'};self.writes=[];self.uploads=[];self.assets=[];self.ref={'ref':'refs/tags/android-private-1-'+self.sha,'object':{'type':'commit','sha':self.sha}}
  self.env=patch.dict(os.environ,{'GH_REPO':'BigCorps/MonitorIA'},clear=True);self.env.start();self.addCleanup(self.env.stop)
 def save(self):(self.apk.parent/'VERIFIED-RELEASE.json').write_text(json.dumps(self.report))
 def api(self,path,method='GET',data=None):
  if method=='POST':
   self.writes.append(data);return self.ref if path.endswith('/git/refs') else self.release
  if path=='repos/BigCorps/MonitorIA':return {'private':True}
  if '/git/matching-refs/' in path:return [self.ref]
  if '?' in path:return []
  return self.assets
 def output(self,args,**kwargs):
  if args[0]=='git':return self.sha
  return (self.apk if args[2].endswith('/10') else self.apk.parent/'VERIFIED-RELEASE.json').read_bytes()
 def upload(self,args,**kwargs):
  self.uploads.append(args);file=pathlib.Path(args[4]);self.assets.append({'id':10 if file.name==self.apk.name else 11,'name':file.name,'browser_download_url':'https://github.com/BigCorps/MonitorIA/releases/download/private/'+file.name})
 def run_publish(self,api=None,output=None):
  with patch.object(p,'api',side_effect=api or self.api),patch.object(p.subprocess,'check_output',side_effect=output or self.output),patch.object(p.subprocess,'run',side_effect=self.upload):return p.publish(self.apk)
 def test_private_draft_verified_download(self):
  r=self.run_publish();self.assertTrue(r['private']);self.assertTrue(r['draft']);self.assertEqual(len(self.uploads),2);self.assertNotIn('--clobber',str(self.uploads));self.assertEqual(self.writes[0]['target_commitish'],self.sha)
 def test_public_never_writes(self):
  with self.assertRaisesRegex(ValueError,'Private repository'):self.run_publish(api=lambda *args,**kwargs:{'private':False})
  self.assertFalse(self.writes);self.assertFalse(self.uploads)
 def test_apk_tampered_never_writes(self):
  self.apk.write_bytes(b'tampered')
  with self.assertRaisesRegex(ValueError,'does not match'):self.run_publish()
  self.assertFalse(self.writes)
 def test_wrong_source_never_writes(self):
  with self.assertRaisesRegex(ValueError,'does not match'):self.run_publish(output=lambda *args,**kwargs:'c'*40)
 def test_missing_certificate_never_writes(self):
  self.report['certificateSha256']='';self.save()
  with self.assertRaisesRegex(ValueError,'certificate'):self.run_publish()
 def test_published_release_never_reused(self):
  self.release['draft']=False
  def api(path,*a,**kw):return [self.release] if '?' in path else self.api(path,*a,**kw)
  with self.assertRaisesRegex(ValueError,'identity/draft'):self.run_publish(api=api)
  self.assertFalse(self.uploads)
 def test_download_mismatch_never_overwrites(self):
  def output(args,**kw):return self.sha if args[0]=='git' else b'wrong'
  with self.assertRaisesRegex(ValueError,'hash mismatch'):self.run_publish(output=output)
  self.assertEqual(len(self.uploads),1)
 def test_existing_assets_are_verified_not_uploaded(self):
  self.upload(['gh','release','upload','tag',str(self.apk)]);self.upload(['gh','release','upload','tag',str(self.apk.parent/'VERIFIED-RELEASE.json')]);self.uploads=[]
  def api(path,*a,**kw):return [self.release] if '?' in path else self.api(path,*a,**kw)
  self.run_publish(api=api);self.assertFalse(self.uploads);self.assertFalse(self.writes)
 def test_wrong_tag_commit_never_uploads(self):
  self.ref['object']['sha']='c'*40
  with self.assertRaisesRegex(ValueError,'Tag does not resolve'):self.run_publish()
  self.assertFalse(self.uploads);self.assertFalse(self.writes)
 def test_annotated_tag_is_dereferenced(self):
  self.ref['object']={'type':'tag','sha':'d'*40}
  def api(path,*a,**kw):return {'object':{'type':'commit','sha':self.sha}} if '/git/tags/' in path else self.api(path,*a,**kw)
  self.run_publish(api=api)
 def test_new_tag_bound_before_release(self):
  def api(path,*a,**kw):return [] if '/git/matching-refs/' in path else self.api(path,*a,**kw)
  self.run_publish(api=api)
  self.assertEqual(self.writes[0],{'ref':self.ref['ref'],'sha':self.sha})
if __name__=='__main__':unittest.main()

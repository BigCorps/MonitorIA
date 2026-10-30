#!/usr/bin/env python3
"""Behavioral verifier tests against a real signed APK; never receives signing keys."""
import json,os,pathlib,shutil,subprocess,sys,tempfile,unittest,zipfile
APK=pathlib.Path(sys.argv.pop(1)).resolve() if len(sys.argv)>1 else None
VERIFY=pathlib.Path(__file__).with_name('verify-release.py').resolve()
class Verify(unittest.TestCase):
 def setUp(self):
  if not APK or not APK.is_file():raise AssertionError('Provide real signed APK')
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name);self.apk=self.root/'candidate.apk';shutil.copyfile(APK,self.apk);self.expected=os.environ['EXPECTED_CERT_SHA256'].replace(':','').strip().lower()
 def verify(self,env=None):return subprocess.run([sys.executable,str(VERIFY),str(self.apk)],env=env or os.environ.copy(),capture_output=True,text=True)
 def test_real_v3_runtime_and_explicit_v2_are_accepted(self):
  r=self.verify();self.assertEqual(r.returncode,0,r.stdout+r.stderr);report=json.loads((self.root/'VERIFIED-RELEASE.json').read_text());self.assertEqual(report['certificateSha256'],self.expected);self.assertEqual(report['package'],'cam.monitoria.agent.privatepilot')
 def test_wrong_certificate_is_rejected(self):
  env=os.environ.copy();env['EXPECTED_CERT_SHA256']='0'*64;r=self.verify(env);self.assertNotEqual(r.returncode,0);self.assertIn('Unexpected release certificate',r.stdout+r.stderr)
 def test_tampered_signed_apk_is_rejected(self):
  with zipfile.ZipFile(self.apk) as z:info=z.getinfo('classes.dex')
  with self.apk.open('r+b') as f:
   f.seek(info.header_offset+26);name_len=int.from_bytes(f.read(2),'little');extra_len=int.from_bytes(f.read(2),'little');offset=info.header_offset+30+name_len+extra_len+3;f.seek(offset);byte=f.read(1);f.seek(offset);f.write(bytes([byte[0]^1]))
  self.assertNotEqual(self.verify().returncode,0);self.assertFalse((self.root/'VERIFIED-RELEASE.json').exists())
 def test_unsigned_apk_is_rejected(self):
  # Repack the real APK to remove its APK Signing Block without needing a key.
  unsigned=self.root/'unsigned.apk'
  with zipfile.ZipFile(self.apk) as src,zipfile.ZipFile(unsigned,'w') as dst:
   for item in src.infolist():dst.writestr(item,src.read(item.filename))
  self.apk=unsigned;self.assertNotEqual(self.verify().returncode,0);self.assertFalse((self.root/'VERIFIED-RELEASE.json').exists())
 def simulated(self,default_scheme='v3',v2=True,v2_cert=None):
  sdk=self.root/'sdk';tools=sdk/'build-tools/35.0.0';tools.mkdir(parents=True);(tools/'aapt').touch()
  signer=tools/'apksigner';signer.write_text('#!/bin/sh\ncase " $* " in\n *" --min-sdk-version "*)\n  printf "Verified using v2 scheme (APK Signature Scheme v2): '+str(v2).lower()+'\\nSigner #1 certificate SHA-256 digest: '+(v2_cert or self.expected)+'\\nNumber of signers: 1\\n" ;;\n *)\n  printf "Verified using '+default_scheme+' scheme (APK Signature Scheme '+default_scheme+'): true\\nSigner #1 certificate SHA-256 digest: '+self.expected+'\\nNumber of signers: 1\\n" ;;\nesac\n');signer.chmod(0o700)
  env=os.environ.copy();env['ANDROID_HOME']=str(sdk);return env
 def test_v3_only_with_missing_v2_is_rejected(self):
  r=self.verify(self.simulated(v2=False));self.assertNotEqual(r.returncode,0);self.assertIn('APK v2 cryptographic signature required',r.stdout+r.stderr)
 def test_v2_only_does_not_replace_runtime_v3_gate(self):
  r=self.verify(self.simulated(default_scheme='v2'));self.assertNotEqual(r.returncode,0);self.assertIn('APK runtime v3 signature required',r.stdout+r.stderr)
 def test_v2_cannot_use_another_certificate(self):
  r=self.verify(self.simulated(v2_cert='f'*64));self.assertNotEqual(r.returncode,0);self.assertIn('APK v2 cryptographic signature required',r.stdout+r.stderr)
 def test_newer_build_tools_do_not_override_pinned_verifier(self):
  real_sdk=pathlib.Path(os.environ.get('ANDROID_HOME') or os.environ['ANDROID_SDK_ROOT']);sdk=self.root/'mixed-sdk';tools=sdk/'build-tools';tools.mkdir(parents=True);(tools/'35.0.0').symlink_to(real_sdk/'build-tools/35.0.0',target_is_directory=True)
  newer=tools/'37.0.0';newer.mkdir()
  for name in ('apksigner','aapt'):
   f=newer/name;f.write_text('#!/bin/sh\necho WRONG_NEWER_SDK_INVOKED >&2\nexit 97\n');f.chmod(0o700)
  env=os.environ.copy();env['ANDROID_HOME']=str(sdk);r=self.verify(env);self.assertEqual(r.returncode,0,r.stdout+r.stderr);self.assertNotIn('WRONG_NEWER_SDK_INVOKED',r.stdout+r.stderr)
 def test_missing_pin_never_falls_back_to_newer_tools(self):
  sdk=self.root/'only-newer';tools=sdk/'build-tools/37.0.0';tools.mkdir(parents=True)
  for name in ('apksigner','aapt'):(tools/name).touch()
  env=os.environ.copy();env['ANDROID_HOME']=str(sdk);r=self.verify(env);self.assertNotEqual(r.returncode,0);self.assertIn('Pinned Build Tools 35.0.0 missing',r.stdout+r.stderr)
if __name__=='__main__':unittest.main()

import importlib.util,sys,tempfile,pathlib,unittest,json,subprocess
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'packaging/linux/pdv'))
import install

class Transactions(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name);self.package=self.root/'package';self.package.mkdir()
  self.prefix=self.root/'opt/monitoria';self.prefix.mkdir(parents=True);self.state=self.root/'state';self.state.mkdir();self.backups=self.root/'backups';self.unit=self.root/'unit'
  (self.prefix/'monitoria-agent').write_text('old');(self.prefix/'ffmpeg').mkdir();(self.prefix/'ffmpeg/lib').mkdir();(self.prefix/'extra-config').write_text('keep')
  (self.state/'identity').write_text('synthetic-key');(self.state/'queue').write_text('synthetic-evidence');self.unit.write_text('common-unit')
  (self.package/'monitoria-agent').write_text('pilot');(self.package/'ffmpeg').mkdir();(self.package/'ffmpeg/lib').mkdir();(self.package/install.SERVICE).write_text('pilot-unit')
  self.m={'ordinaryCoreSha256':install.digest(self.prefix/'monitoria-agent')}
  self.patches=[patch.object(install,k,v) for k,v in {'PREFIX':self.prefix,'STATE':self.state,'BACKUPS':self.backups,'UNIT':self.unit,'PACKAGE':self.package}.items()]
  self.patches += [patch.object(install,'verify',return_value=self.m),patch.object(install,'verify_manifest',return_value=self.m),patch.object(install,'preflight'),patch.object(install,'private_root_dir',return_value=True),patch.object(install,'command'),patch.object(install,'ctl'),patch('pwd.getpwnam',return_value=type('User',(),{'pw_uid':0,'pw_gid':0})()),patch('os.fchown')]
  for p in self.patches:p.start()
 def tearDown(self):
  for p in reversed(self.patches):p.stop()
  self.tmp.cleanup()
 def assert_state(self):
  self.assertEqual((self.state/'identity').read_text(),'synthetic-key');self.assertEqual((self.state/'queue').read_text(),'synthetic-evidence');self.assertEqual((self.prefix/'extra-config').read_text(),'keep')
 def test_upgrade_and_explicit_common_rollback_preserve_identity_and_queues(self):
  with patch.object(install,'ready'),patch.object(install,'private_root_dir',return_value=True):install.upgrade();self.assertEqual((self.prefix/'monitoria-agent').read_text(),'pilot');install.rollback()
  self.assertEqual((self.prefix/'monitoria-agent').read_text(),'old');self.assertEqual(self.unit.read_text(),'common-unit');self.assert_state()
 def test_explicit_rollback_does_not_require_healthy_pilot(self):
  with patch.object(install,'ready'):install.upgrade();install.rollback()
  install.preflight.assert_called_with(False)
  self.assert_state()
 def test_crash_readiness_failure_restores_complete_previous_install(self):
  with patch.object(install,'ready',side_effect=[RuntimeError('synthetic crash'),None]):
   with self.assertRaises(RuntimeError):install.upgrade()
  self.assertEqual((self.prefix/'monitoria-agent').read_text(),'old');self.assertEqual(self.unit.read_text(),'common-unit');self.assert_state()
 def test_symlink_temp_never_changes_external_ownership(self):
  external=self.root/'external';external.mkdir();(self.state/'pdv-tmp').symlink_to(external,target_is_directory=True)
  with patch.object(install,'ready'),patch.object(install.os,'fchown') as chown:
   with self.assertRaises(ValueError):install.upgrade()
   chown.assert_not_called()
  self.assert_state()
 def test_failed_stop_never_overwrites_running_binary(self):
  with patch.object(install,'ctl',side_effect=RuntimeError('synthetic stop failure')):
   with self.assertRaises(RuntimeError):install.upgrade()
  self.assertEqual((self.prefix/'monitoria-agent').read_text(),'old');self.assert_state()
 def test_failed_package_verification_never_stops_service(self):
  with patch.object(install,'verify',side_effect=ValueError('corrupt')),patch.object(install,'ctl') as ctl:
   with self.assertRaises(ValueError):install.upgrade()
   ctl.assert_not_called()
 def test_failed_disk_preflight_never_changes_state(self):
  with patch.object(install,'preflight',side_effect=RuntimeError('disk full')),patch.object(install,'ctl') as ctl:
   with self.assertRaises(RuntimeError):install.upgrade()
   ctl.assert_not_called()
  self.assert_state()
 def test_unknown_previous_binary_is_not_replaced(self):
  self.m['ordinaryCoreSha256']='0'*64
  with patch.object(install.subprocess,'check_output',return_value='{}'),patch.object(install,'ctl') as ctl:
   with self.assertRaises(KeyError):install.upgrade()
   ctl.assert_not_called()
 def test_wrong_running_variant_never_becomes_ready(self):
  with patch.object(install.subprocess,'check_output',return_value=json.dumps({'serviceVariantConfirmed':False,'productionReconciliationReady':False,'endToEndReady':False})),patch.object(install.time,'sleep'):
   with self.assertRaises(RuntimeError):install.ready(True)
 def test_gated_pilot_exit2_can_confirm_only_service_variant(self):
  data=json.dumps({'serviceVariantConfirmed':True,'productionReconciliationReady':False,'endToEndReady':False})
  with patch.object(install.subprocess,'check_output',side_effect=subprocess.CalledProcessError(2,[],output=data)):install.ready(True)

 def test_start_rate_limit_is_reset_before_every_start(self):
  # A crash-looping pilot exhausts StartLimitBurst=10/3600s; without reset-failed
  # the explicit rollback (documented for a broken pilot) is refused by systemd.
  calls=[]
  with patch.object(install,'ready'),patch.object(install,'ctl',side_effect=lambda *a:calls.append(a)):
   install.upgrade();install.rollback()
  starts=[i for i,c in enumerate(calls) if c==('start',)]
  self.assertEqual(len(starts),2)
  for i in starts:self.assertEqual(calls[i-1],('reset-failed',),calls)
  self.assert_state()

if __name__=='__main__':unittest.main()

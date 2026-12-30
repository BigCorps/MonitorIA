import importlib.util,json,os,pathlib,subprocess,sys,tempfile,unittest,copy
BASE=pathlib.Path(__file__).resolve().parents[2]/'infra/cloud-assisted'
sys.path.insert(0,str(BASE))
import cloudctl
spec=importlib.util.spec_from_file_location('source_writer',BASE/'write-source.py');writer=importlib.util.module_from_spec(spec);spec.loader.exec_module(writer)
spec=importlib.util.spec_from_file_location('artifacts',BASE/'stage-artifacts.py');artifacts=importlib.util.module_from_spec(spec);spec.loader.exec_module(artifacts)
def uid(n):return f'00000000-0000-4000-8000-{n:012d}'
def manifest():
    return {'sshCidr':'8.8.8.8/32','installations':[{'installationId':uid(n),'organizationId':uid(n+10),'networkSlot':n,'storageGiB':4,'backend':[{'host':'monitoria.cam','addresses':['1.1.1.1']}],'sources':[{'sourceId':uid(n+20),'protocol':'rtsp','address':'8.8.4.4','port':554}]} for n in [1,2]]}
class InfraTests(unittest.TestCase):
    def test_render_idempotent_isolates_and_preserves(self):
        data=manifest()
        with tempfile.TemporaryDirectory() as directory:
            a=cloudctl.render(data,directory);b=cloudctl.render(data,directory);self.assertEqual(a,b)
            for row in data['installations']:
                identity=row['installationId'];agent=a[f'/etc/systemd/system/monitoria-cloud-agent-{identity}.service'][0]
                self.assertIn(cloudctl.linux_user(identity),agent);self.assertIn(f'NetworkNamespacePath=/run/netns/mc-{identity}',agent)
                self.assertIn('MemoryMax=1024M',agent);self.assertIn('LimitCORE=0',agent)
                self.assertIn('RestrictAddressFamilies=AF_INET AF_UNIX AF_NETLINK',agent)
                mount=a['/etc/systemd/system/'+cloudctl.mount_unit(identity)][0];self.assertIn('nodev,nosuid,noexec',mount)
                media=a[f'/etc/systemd/system/monitoria-cloud-media-{identity}.service'][0];self.assertIn('LoadCredential=relay.json:',media);self.assertIn('StandardError=null',media)
                self.assertIn('RestrictAddressFamilies=AF_INET AF_UNIX\n',media)
                self.assertNotIn('AF_NETLINK',media)
            self.assertNotEqual(cloudctl.linux_user(uid(1)),cloudctl.linux_user(uid(2)))
            nft=a['/etc/monitoria-cloud/network.nft'][0];self.assertNotIn('flush ruleset',nft);self.assertIn('policy drop',nft);self.assertIn('8.8.4.4 . 554',nft)
            for identity in [uid(1),uid(2)]:
                expected=subprocess.check_output(['systemd-escape','--path','--suffix=mount','/var/lib/monitoria-cloud/'+identity],text=True).strip()
                self.assertEqual(expected,cloudctl.mount_unit(identity))
            self.assertFalse(any('relay.json' in path for path in a)) # Render never creates or overwrites source secrets.
    def test_reserved_input_and_identity_rejected(self):
        for ip in ['127.0.0.1','10.0.0.1','100.100.100.200','169.254.169.254','192.168.1.1','198.18.1.1','192.0.2.1','224.0.0.1','::ffff:8.8.8.8']:
            data=manifest();data['installations'][0]['sources'][0]['address']=ip
            with self.assertRaises(ValueError):cloudctl.validate(data)
        data=manifest();data['installations'][1]['networkSlot']=1
        with self.assertRaises(ValueError):cloudctl.validate(data)
        data=manifest();data['installations'][0]['password']='secret'
        with self.assertRaises(ValueError):cloudctl.validate(data)
    def test_pin_sources_and_dns_rebinding_no_network(self):
        source=manifest()['installations'][0]['sources'][0]
        resolve=lambda *a,**k:[(2,1,6,'',('8.8.4.4',554))]
        result=writer.pinned_url('rtsp://operator:secret@camera.example/live',source,resolve)
        self.assertEqual(result,'rtsp://operator:secret@8.8.4.4:554/live')
        for ips in [['127.0.0.1'],['8.8.4.4','10.0.0.1'],['8.8.4.4','2001:4860:4860::8888'],['1.1.1.1']]:
            resolve=lambda *a,ips=ips,**k:[(2,1,6,'',(ip,554)) for ip in ips]
            with self.assertRaises(ValueError):writer.pinned_url('rtsp://camera.example/live',source,resolve)
        config=writer.media_config({uid(21):result})
        self.assertEqual(config['rtspAddress'],'10.253.0.1:8554');self.assertFalse(config['rtmp']);self.assertFalse(config['webrtc'])
    def test_unsafe_archive_cannot_write_outside_target(self):
        import tarfile,io
        with tempfile.TemporaryDirectory() as directory:
            archive=pathlib.Path(directory)/'bad.tgz'
            with tarfile.open(archive,'w:gz') as tar:
                entry=tarfile.TarInfo('../escape');entry.size=1;tar.addfile(entry,io.BytesIO(b'x'))
            root=pathlib.Path(directory)/'out';root.mkdir()
            with self.assertRaises(ValueError):artifacts.unpack(archive,root)
            self.assertFalse((pathlib.Path(directory)/'escape').exists())
    def test_root_target_gate_prevents_local_install(self):
        if os.uname().nodename!=cloudctl.HOST:
            with self.assertRaises(ValueError):cloudctl.local_root()

class PreparationTests(unittest.TestCase):
    def test_official_106_contract_and_safety_order(self):
        ipc=(BASE/'runtime-ipc.py').read_text();writer_source=(BASE/'write-source.py').read_text()
        self.assertIn("'manualRtspUrl':",ipc);self.assertIn("'hosts':['10.253.0.1']",ipc)
        config=writer.media_config({uid(21):'rtsp://8.8.4.4:554/live'})
        self.assertEqual(set(config['paths']),{'stream0'})
        with self.assertRaises(ValueError):writer.media_config({'a':'rtsp://8.8.4.4/live','b':'rtsp://8.8.4.4/other'})
        data=manifest();data['installations'][0]['sources']*=2
        with self.assertRaises(ValueError):cloudctl.validate(data)
        bootstrap=(BASE/'bootstrap-host.sh').read_text()
        self.assertNotIn('systemctl mask',bootstrap)
        self.assertLess(bootstrap.index('--confirmed-second-key-login'),bootstrap.index('apt-get update'))
        secure=(BASE/'secure-host.sh').read_text();self.assertIn("connection!=secured['sshConnection']",secure)
        self.assertIn("ROOT/'firewall-approved'",(BASE/'cloudctl.py').read_text())
    def test_staging_accepts_only_official_top_directory(self):
        import tarfile,io
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);archive=root/'official.tgz';out=root/'out';out.mkdir()
            with tarfile.open(archive,'w:gz') as tar:
                entry=tarfile.TarInfo('monitoria-agent-linux-x64/monitoria-agent');entry.size=1;tar.addfile(entry,io.BytesIO(b'x'))
            artifacts.unpack(archive,out)
            self.assertTrue((out/'monitoria-agent-linux-x64/monitoria-agent').is_file())
            self.assertIn("source/'monitoria-agent-linux-x64'",(BASE/'stage-artifacts.py').read_text())

class FirewallApprovalTests(unittest.TestCase):
    def test_stale_approval_never_reaches_firewall_mutations(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            (root/'inventory.json').write_text(json.dumps(manifest()))
            (root/'host-secured').write_text(json.dumps({'sshCidr':manifest()['sshCidr'],'admin':'operator','hardenId':'new'}))
            (root/'firewall-approved').write_text(json.dumps({'sshCidr':manifest()['sshCidr'],'admin':'operator','hardenId':'old','postHardenKeyLogin':True}))
            with patch.object(cloudctl,'ROOT',root),patch.object(cloudctl,'local_root',lambda:None),patch.object(cloudctl,'call') as call:
                with self.assertRaisesRegex(ValueError,'stale_firewall_approval'):cloudctl.firewall()
                call.assert_not_called()

class WindowsCheckoutTests(unittest.TestCase):
    def test_git_windows_checkout_preserves_exact_linux_script_bytes(self):
        repo=BASE.parents[1]
        names=['infra/cloud-assisted/bootstrap-host.sh','infra/cloud-assisted/cloudctl.py','infra/cloud-assisted/runtime-ipc.py']
        with tempfile.TemporaryDirectory() as directory:
            subprocess.run(['git','-c','core.autocrlf=true','checkout-index','--prefix='+directory+'/',*names],cwd=repo,check=True)
            for name in names:
                actual=(pathlib.Path(directory)/name).read_bytes()
                self.assertNotIn(b'\r',actual)
                self.assertEqual(actual,subprocess.check_output(['git','show','HEAD:'+name],cwd=repo))


class PushRTMPPilotTests(unittest.TestCase):
    def source(self):
        return {'sourceId':uid(21),'protocol':'rtmp','address':'8.8.4.4',
                'port':1935,'ingestMode':'push_rtmp','ingressPort':444}

    def test_native_mibo_path_and_agent_106(self):
        source=self.source()
        path='live/liveStream_ROZM1807457RW_0_0'
        config=writer.push_media_config(source,path,1)
        self.assertTrue(config['rtmp'])
        self.assertEqual(config['rtmpAddress'],'10.254.1.2:1935')
        self.assertEqual(set(config['paths']),{path})
        self.assertEqual(config['authInternalUsers'][0]['permissions'],[{'action':'publish','path':path}])
        self.assertEqual(config['authInternalUsers'][0]['ips'],['8.8.4.4/32'])
        self.assertEqual(config['authInternalUsers'][1]['permissions'],[{'action':'read','path':path}])
        self.assertIn('manualRtspUrl',(BASE/'runtime-ipc.py').read_text())
        self.assertIn("source.get('ingestMode') in ('push_rtmp','push_rtmp_link')",(BASE/'runtime-ipc.py').read_text())
        self.assertIn("'username':'bridge','password':''",(BASE/'runtime-ipc.py').read_text())
        self.assertNotIn("'username':'','password':''",(BASE/'runtime-ipc.py').read_text())
        for invalid in ['stream0','../etc/passwd','live/bad?x=1','live//stream','']:
            with self.assertRaises(ValueError):writer.validated_publish_path(invalid)

    def test_dedicated_dnat_and_isolation(self):
        data=manifest();data['installations'][0]['sources']=[self.source()]
        with tempfile.TemporaryDirectory() as directory:
            files=cloudctl.render(data,directory)
        net=files['/etc/monitoria-cloud/network.nft'][0]
        self.assertIn('ip saddr 8.8.4.4 tcp dport 444 dnat to 10.254.1.2:1935',net)
        self.assertIn('ip saddr 8.8.4.4 ip daddr 10.254.1.2 tcp dport 1935 ct state new',net)
        tenant=files['/etc/monitoria-cloud/'+uid(1)+'/namespace.nft'][0]
        self.assertIn('ct state established,related accept',tenant)
        self.assertIn('ip saddr 8.8.4.4 ip daddr 10.254.1.2 tcp dport 1935',tenant)
        self.assertNotIn('8.8.4.4 . 1935',net)
        self.assertNotIn('10.254.1.2',files['/etc/monitoria-cloud/'+uid(2)+'/namespace.nft'][0])
        self.assertFalse(any('relay.json' in key for key in files))

    def test_link_based_push_no_public_source_ip_and_exact_secret_path(self):
        source={'sourceId':uid(21),'protocol':'rtmp','port':1935,
                'ingestMode':'push_rtmp_link','ingressPort':444}
        data=manifest();data['installations'][0]['sources']=[source]
        cloudctl.validate(data)
        with tempfile.TemporaryDirectory() as directory:
            files=cloudctl.render(data,directory)
        rules=files['/etc/monitoria-cloud/network.nft'][0]
        self.assertIn('fib daddr type local tcp dport 444 dnat to 10.254.1.2:1935',rules)
        self.assertNotIn('ip saddr 8.8.4.4 tcp dport 444',rules)
        self.assertIn('ct state new limit rate 12/minute accept',rules)
        tenant=files['/etc/monitoria-cloud/'+uid(1)+'/namespace.nft'][0]
        self.assertIn('ip daddr 10.254.1.2 tcp dport 1935',tenant)
        self.assertNotIn('8.8.4.4',tenant)
        # An unrelated tenant remains IP-pinned and isolated.
        other=files['/etc/monitoria-cloud/'+uid(2)+'/namespace.nft'][0]
        self.assertNotIn('10.254.1.2',other)
        secret='A'*43
        path='live/'+secret
        media=writer.push_link_media_config(source,path,1)
        self.assertEqual(media['authInternalUsers'][0]['ips'],[])
        self.assertEqual(media['authInternalUsers'][0]['permissions'],[{'action':'publish','path':path}])
        self.assertEqual(media['authInternalUsers'][1]['permissions'],[{'action':'read','path':path}])
        self.assertEqual(media['authInternalUsers'][1]['ips'],['127.0.0.1','10.253.0.1'])
        self.assertEqual(set(media['paths']),{path})
        for invalid in ['live/short','stream0','live/../escape','live/'+('A'*44),
                        'live/'+('A'*42)+'/', 'live/a?x=1']:
            with self.assertRaises(ValueError):writer.push_link_media_config(source,invalid,1)
        forbidden=copy.deepcopy(data);forbidden['installations'][0]['sources'][0]['address']='8.8.4.4'
        with self.assertRaises(ValueError):cloudctl.validate(forbidden)
        missing=copy.deepcopy(data);missing['installations'][0]['sources'][0].pop('ingressPort')
        with self.assertRaises(ValueError):cloudctl.validate(missing)

    def test_link_mode_is_explicit_and_never_changes_legacy_publisher(self):
        self.assertEqual(self.source()['ingestMode'],'push_rtmp')
        old=writer.push_media_config(self.source(),'live/liveStream_ROZM1807457RW_0_0',1)
        self.assertEqual(old['authInternalUsers'][0]['ips'],['8.8.4.4/32'])
        self.assertIn("secrets.token_urlsafe(32)",(BASE/'write-source.py').read_text())
        self.assertIn('existing_link_requires_explicit_rotate',(BASE/'write-source.py').read_text())
        self.assertIn('stop_only_this_installation_before_migration',(BASE/'convert-rtmp-link.py').read_text())

    def test_no_port_collision_between_clients(self):
        data=manifest();data['installations'][0]['sources']=[self.source()]
        data['installations'][1]['sources']=[{**self.source(),'sourceId':uid(22)}]
        with self.assertRaises(ValueError):cloudctl.validate(data)
        data['installations'][1]['sources'][0]['ingressPort']=21000
        cloudctl.validate(data)

if __name__=='__main__':unittest.main()

class PinnedAgentRuntimeTests(unittest.TestCase):
    """Regression: new link tenants need the pilot v2 (manualRtspUrl); existing rows stay byte-identical."""
    POTENGI_LIKE = uid(1)

    def mixed(self):
        data = manifest()
        data['installations'][1]['agentRuntime'] = 'cloud-link-782dd740'
        return data

    def test_existing_rows_keep_official_path_and_identical_bytes(self):
        before, after = manifest(), self.mixed()
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            old = cloudctl.render(before, a); new = cloudctl.render(after, b)
        for path, content in old.items():
            if self.POTENGI_LIKE in path:
                self.assertEqual(new[path], content, path)
        agent = new[f'/etc/systemd/system/monitoria-cloud-agent-{self.POTENGI_LIKE}.service'][0]
        self.assertIn('ExecStart=/opt/monitoria-cloud/agent-1.0.6/monitoria-agent service', agent)

    def test_pinned_runtime_selects_dedicated_executable_with_official_ffmpeg(self):
        with tempfile.TemporaryDirectory() as d:
            files = cloudctl.render(self.mixed(), d)
        agent = files[f'/etc/systemd/system/monitoria-cloud-agent-{uid(2)}.service'][0]
        self.assertIn('ExecStart=/opt/monitoria-cloud/agent-cloud-link-782dd740/monitoria-agent service', agent)
        self.assertIn('MONITORIA_FFMPEG_PATH=/opt/monitoria-cloud/agent-1.0.6/ffmpeg/ffmpeg', agent)
        self.assertIn('MemoryMax=1024M', agent); self.assertIn('CPUQuota=100%', agent)

    def test_unknown_or_extra_runtime_fields_rejected(self):
        for value in ['latest', '../agent', '', None]:
            data = manifest(); data['installations'][0]['agentRuntime'] = value
            with self.assertRaises(ValueError): cloudctl.validate(data)

    def test_runtime_digest_owner_and_mode_verified(self):
        from unittest import mock
        with tempfile.TemporaryDirectory() as d:
            exe = pathlib.Path(d) / 'monitoria-agent'; exe.write_bytes(b'pilot-v2'); exe.chmod(0o755)
            good = {'t': {'directory': d, 'sha256': cloudctl.file_sha256(exe)}}
            with mock.patch.dict(cloudctl.AGENT_RUNTIMES, good, clear=True):
                # Keep the real owner check on every runner. Simulate only the UID
                # of this disposable fixture when a non-root runner cannot chown.
                self.assertEqual(cloudctl.verify_agent_runtime('t'), exe.stat().st_uid == 0)
                real_stat = pathlib.Path.stat
                def with_owner(path, *args, **kwargs):
                    actual = real_stat(path, *args, **kwargs)
                    if path != exe: return actual
                    fields = list(actual)
                    fields[4] = fixture_uid
                    return os.stat_result(fields)
                with mock.patch.object(pathlib.Path, 'stat', with_owner):
                    fixture_uid = 1000
                    self.assertFalse(cloudctl.verify_agent_runtime('t'))
                    fixture_uid = 0
                    self.assertTrue(cloudctl.verify_agent_runtime('t'))
                    exe.chmod(0o777); self.assertFalse(cloudctl.verify_agent_runtime('t')); exe.chmod(0o755)
                    exe.write_bytes(b'official-1.0.6'); self.assertFalse(cloudctl.verify_agent_runtime('t'))
                    self.assertFalse(cloudctl.verify_agent_runtime('missing'))
        self.assertFalse(cloudctl.verify_agent_runtime('cloud-link-782dd740', '/nonexistent'))

    @unittest.skipUnless(os.geteuid() == 0, 'chown requires root')
    def test_stage_cloud_agent_is_pinned_immutable_and_isolated(self):
        from unittest import mock
        with tempfile.TemporaryDirectory() as base, tempfile.TemporaryDirectory() as src:
            official = pathlib.Path(base) / 'agent-1.0.6'; official.mkdir(); (official / 'monitoria-agent').write_bytes(b'official')
            binary = pathlib.Path(src) / 'monitoria-agent'; binary.write_bytes(b'pilot-v2')
            entry = {'cloud-link-test': {'directory': base + '/agent-cloud-link-test', 'sha256': cloudctl.file_sha256(binary)}}
            with mock.patch.dict(cloudctl.AGENT_RUNTIMES, entry, clear=True), mock.patch.object(artifacts, 'local_root'):
                with self.assertRaises(ValueError): artifacts.stage_cloud_agent('cloud-link-test', official / 'monitoria-agent', pathlib.Path(base))
                artifacts.stage_cloud_agent('cloud-link-test', binary, pathlib.Path(base))
                staged = pathlib.Path(base) / 'agent-cloud-link-test' / 'monitoria-agent'
                self.assertEqual(staged.read_bytes(), b'pilot-v2'); self.assertTrue(cloudctl.verify_agent_runtime('cloud-link-test'))
                artifacts.stage_cloud_agent('cloud-link-test', binary, pathlib.Path(base))  # idempotent
                staged.chmod(0o644); staged.write_bytes(b'tampered'); staged.chmod(0o755)
                with self.assertRaises(ValueError): artifacts.stage_cloud_agent('cloud-link-test', binary, pathlib.Path(base))
            self.assertEqual((official / 'monitoria-agent').read_bytes(), b'official')

class PilotRenderCompatibilityTests(unittest.TestCase):
    PILOT_CLOUDCTL_BLOB = 'ad76696af84ab63260fccadf8b72ec710d9f70e4'  # cloudctl.py from PR #154 (caf0ecc), installed on the VM

    def test_legacy_inventory_renders_byte_identical_to_installed_pilot(self):
        try:
            source = subprocess.check_output(['git', 'cat-file', '-p', self.PILOT_CLOUDCTL_BLOB], cwd=BASE, stderr=subprocess.DEVNULL)
        except (subprocess.CalledProcessError, FileNotFoundError):
            self.skipTest('pilot blob unavailable in this checkout')
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d) / 'pilot_cloudctl.py'; path.write_bytes(source)
            spec = importlib.util.spec_from_file_location('pilot_cloudctl', path); pilot = importlib.util.module_from_spec(spec); spec.loader.exec_module(pilot)
        data = manifest()
        data['installations'][0]['sources'][0] = {'sourceId': uid(21), 'protocol': 'rtmp', 'port': 1935, 'address': '8.8.4.4', 'ingestMode': 'push_rtmp', 'ingressPort': 444}
        data['installations'][1]['sources'][0] = {'sourceId': uid(22), 'protocol': 'rtmp', 'port': 1935, 'ingestMode': 'push_rtmp_link', 'ingressPort': 21000}
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            self.assertEqual(pilot.render(copy.deepcopy(data), a), cloudctl.render(copy.deepcopy(data), b))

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
                mount=a['/etc/systemd/system/'+cloudctl.mount_unit(identity)][0];self.assertIn('nodev,nosuid,noexec',mount)
                media=a[f'/etc/systemd/system/monitoria-cloud-media-{identity}.service'][0];self.assertIn('LoadCredential=relay.json:',media);self.assertIn('StandardError=null',media)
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
    def test_official_105_contract_and_safety_order(self):
        ipc=(BASE/'runtime-ipc.py').read_text();writer_source=(BASE/'write-source.py').read_text()
        self.assertNotIn("'manualRtspUrl':",ipc);self.assertIn("'hosts':['10.253.0.1']",ipc)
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
    def push_spec(self):
        data=manifest()
        data['installations'][0]['sources']=[{
            'sourceId':uid(21),'protocol':'rtmp','address':'8.8.4.4','port':1935,
            'ingestMode':'push_rtmp','ingressPort':21000}]
        return data

    def test_only_fixed_ip_tenant_port_is_reachable(self):
        data=self.push_spec()
        with tempfile.TemporaryDirectory() as directory:
            files=cloudctl.render(data,directory)
        network=files['/etc/monitoria-cloud/network.nft'][0]
        self.assertIn('ip saddr 8.8.4.4 tcp dport 21000 dnat to 10.254.1.2:1935',network)
        self.assertIn('ip saddr 8.8.4.4 ip daddr 10.254.1.2 tcp dport 1935 ct state new',network)
        tenant=files['/etc/monitoria-cloud/'+uid(1)+'/namespace.nft'][0]
        self.assertIn('ip saddr 8.8.4.4 ip daddr 10.254.1.2 tcp dport 1935',tenant)
        self.assertNotIn('8.8.4.4 . 1935',network)
        self.assertIn('ct state established,related accept',tenant) # reply packets on approved inbound TCP must pass
        other=files['/etc/monitoria-cloud/'+uid(2)+'/namespace.nft'][0]
        self.assertNotIn('10.254.1.2',other)
        self.assertFalse(any('relay.json' in path for path in files))

    def test_unique_ingress_port_and_protocol_enforced(self):
        data=self.push_spec()
        data['installations'][1]['sources']=[{
            'sourceId':uid(22),'protocol':'rtmp','address':'8.8.4.4','port':1935,
            'ingestMode':'push_rtmp','ingressPort':21000}]
        with self.assertRaises(ValueError):cloudctl.validate(data)
        data['installations'][1]['sources'][0]['ingressPort']=443
        with self.assertRaises(ValueError):cloudctl.validate(data)
        data['installations'][1]['sources'][0]['ingressPort']=21001
        data['installations'][1]['sources'][0]['protocol']='rtsp'
        with self.assertRaises(ValueError):cloudctl.validate(data)

    def test_publisher_secret_and_private_reader(self):
        source=self.push_spec()['installations'][0]['sources'][0]
        for invalid in ['short', 'a'*31, 'bad&'+'x'*40, '']:
            with self.assertRaises(ValueError):writer.push_media_config(source,invalid,1)
        conf=writer.push_media_config(source,'x'*64,1)
        self.assertTrue(conf['rtmp'])
        self.assertEqual(conf['rtmpAddress'],'10.254.1.2:1935')
        self.assertEqual(conf['paths']['stream0']['source'],'publisher')
        publish,read=conf['authInternalUsers']
        self.assertEqual(publish['permissions'],[{'action':'publish','path':'stream0'}])
        self.assertEqual(publish['ips'],['8.8.4.4/32'])
        self.assertEqual(read['permissions'],[{'action':'read','path':'stream0'}])
        self.assertNotIn('publish',str(read['permissions']))

    def test_push_activation_fails_without_separate_review(self):
        from unittest.mock import patch
        data=self.push_spec()
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(cloudctl,'ROOT',pathlib.Path(directory)),patch.object(cloudctl,'local_root',lambda:None):
                with patch.object(cloudctl,'call') as called:
                    inv=pathlib.Path(directory)/'inventory.json';inv.write_text(json.dumps(data))
                    with self.assertRaisesRegex(ValueError,'push_pilot_missing_real_review'):
                        cloudctl.runtime(uid(1))
                    called.assert_not_called()

if __name__=='__main__':unittest.main()

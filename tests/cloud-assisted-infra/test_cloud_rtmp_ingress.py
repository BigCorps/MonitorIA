"""Offline tenant ingress policy checks: never alter a live firewall."""
import sys, pathlib, tempfile, unittest, json
ROOT=pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'infra/cloud-assisted'))
import cloudctl

def uid(n):return f'00000000-0000-4000-8000-{n:012d}'
def entry(n,proto,source,port):
    return {'installationId':uid(n),'organizationId':uid(100+n),
        'networkSlot':n,'storageGiB':4,
        'backend':[{'host':'monitoria.cam','addresses':['1.1.1.1']}],
        'sources':[{'sourceId':uid(200+n),'protocol':proto,'address':source,'port':port}]}
def sample():
    return {'sshCidr':'8.8.8.8/32',
            'installations':[entry(1,'rtmp_push','191.5.125.51',20001),
                             entry(2,'rtsp','8.8.4.4',554),
                             entry(3,'rtmp_push','189.33.23.23',20003)]}

class IngressTests(unittest.TestCase):
    def test_render_has_strict_per_customer_dnat_and_no_extra_lan_access(self):
        spec=sample()
        with tempfile.TemporaryDirectory() as d:
            out=cloudctl.render(spec,d)
            host=out['/etc/monitoria-cloud/network.nft'][0]
            self.assertIn('ip saddr 191.5.125.51 ip daddr 45.231.133.85 tcp dport 20001 dnat to 10.254.1.2:1935',host)
            self.assertIn('ip saddr 189.33.23.23 ip daddr 45.231.133.85 tcp dport 20003 dnat to 10.254.3.2:1935',host)
            self.assertIn('ip saddr 191.5.125.51 ip daddr 10.254.1.2 tcp dport 1935 ct state new accept',host)
            self.assertNotIn('tcp dport 20002 dnat',host)
            self.assertNotIn('191.5.125.51 . 20001',host)
            c1=out['/etc/monitoria-cloud/'+uid(1)+'/namespace.nft'][0]
            c2=out['/etc/monitoria-cloud/'+uid(2)+'/namespace.nft'][0]
            c3=out['/etc/monitoria-cloud/'+uid(3)+'/namespace.nft'][0]
            self.assertIn('iifname "mcn1" ip saddr 191.5.125.51 ip daddr 10.254.1.2 tcp dport 1935 ct state new accept',c1)
            self.assertNotIn('191.5.125.51',c2)
            self.assertNotIn('189.33.23.23',c1)
            self.assertNotIn('191.5.125.51',c3)
            self.assertIn('ct state established,related accept',c1)
            self.assertIn('policy drop',c1)
            self.assertIn('BIN = ',(ROOT/'infra/cloud-assisted/cloudctl.py').read_text())
    def test_forbid_private_origin_and_arbitrary_public_ports(self):
        for bad_ip in ['192.168.1.8','127.0.0.1','10.0.0.2']:
            spec=sample();spec['installations'][0]['sources'][0]['address']=bad_ip
            with self.assertRaises(ValueError):cloudctl.validate(spec)
        for bad_port in [1935,444,20003,21000,0]:
            spec=sample();spec['installations'][0]['sources'][0]['port']=bad_port
            with self.assertRaises(ValueError):cloudctl.validate(spec)
        spec=sample();spec['installations'][0]['sources'][0]['protocol']='rtmp_push'
        spec['installations'][0]['sources'][0]['evil']='secret'
        with self.assertRaises(ValueError):cloudctl.validate(spec)
    def test_remote_no_ip_uses_timeboxed_nft_set_and_separate_auth_user(self):
        spec={'sshCidr':'8.8.8.8/32','installations':[
            entry(4,'rtmp_push_remote','pending',20004)]}
        with tempfile.TemporaryDirectory() as d:
            out=cloudctl.render(spec,d)
            nft=out['/etc/monitoria-cloud/network.nft'][0]
            self.assertIn('set remote_enroll { type ipv4_addr . inet_service; flags timeout; }',nft)
            self.assertIn('set remote_pinned { type ipv4_addr . ipv4_addr . inet_service; }',nft)
            self.assertIn('ip daddr 45.231.133.85 tcp dport 20004 dnat to 10.254.4.2:1935',nft)
            self.assertIn('@remote_enroll',nft)
            self.assertIn('@remote_pinned',nft)
            self.assertIn('ip daddr 10.254.4.2 tcp dport 1935 jump remote_gate_4',nft)
            self.assertIn('chain remote_gate_4',nft)
            self.assertIn('ct state established,related ip daddr . tcp dport @remote_enroll accept',nft)
            self.assertIn('ip saddr . ip daddr . tcp dport @remote_pinned accept',nft)
            self.assertLess(nft.index('jump remote_gate_4'), nft.index('ct state established,related accept',nft.index('chain forward')))
            self.assertIn('    drop\n  }',nft[nft.index('chain remote_gate_4'):nft.index('chain remote_gate_4')+420])
            self.assertNotIn('ip saddr pending',nft)
            self.assertNotIn('pending . 20004',nft)
            self.assertNotIn('0.0.0.0/0',nft)
            unit='monitoria-cloud-remote-gate-'+uid(4)+'.service'
            gate=out['/etc/systemd/system/'+unit][0]
            self.assertIn('User=mg',gate)
            self.assertIn('NetworkNamespacePath=/run/netns/mc-'+uid(4),gate)
            self.assertIn('NoNewPrivileges=yes',gate)
            self.assertIn('CapabilityBoundingSet=',gate)
            media=out['/etc/systemd/system/monitoria-cloud-media-'+uid(4)+'.service'][0]
            self.assertIn('Requires='+unit,media)
            self.assertIn('After='+unit,media)
            ns=out['/etc/monitoria-cloud/'+uid(4)+'/namespace.nft'][0]
            self.assertIn('iifname "mcn4" ip daddr 10.254.4.2 tcp dport 1935 ct state new accept',ns)
            self.assertNotIn('192.168.1.8',ns)
            self.assertIn('policy drop',ns)

    def test_remote_rejects_unverified_ips_even_in_inventory(self):
        for wrong in ['192.168.1.8','8.8.8.8','']:
            spec={'sshCidr':'8.8.8.8/32','installations':[
                entry(4,'rtmp_push_remote',wrong,20004)]}
            with self.assertRaises(ValueError):cloudctl.validate(spec)
        for wrong in [1935,20001,21004,0]:
            spec={'sshCidr':'8.8.8.8/32','installations':[
                entry(4,'rtmp_push_remote','pending',wrong)]}
            with self.assertRaises(ValueError):cloudctl.validate(spec)

    def test_existing_pull_plan_unmodified(self):
        spec={'sshCidr':'8.8.8.8/32','installations':[entry(2,'rtsp','8.8.4.4',554)]}
        with tempfile.TemporaryDirectory() as d:
            out=cloudctl.render(spec,d)
            self.assertNotIn('dnat to 10.254',out['/etc/monitoria-cloud/network.nft'][0])
            self.assertIn('8.8.4.4 . 554',out['/etc/monitoria-cloud/network.nft'][0])
            self.assertIn('policy drop',out['/etc/monitoria-cloud/'+uid(2)+'/namespace.nft'][0])

if __name__=='__main__':unittest.main()

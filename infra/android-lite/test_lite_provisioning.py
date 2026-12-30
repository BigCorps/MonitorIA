import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'cloud-assisted'))
import cloudctl


def row(i, mode):
    def uid(n):
        return f'00000000-0000-4000-8000-{n:012d}'
    obj = {'installationId': uid(i), 'organizationId': uid(i + 10), 'networkSlot': i,
           'storageGiB': 4, 'backend': [{'host': 'monitoria.cam', 'addresses': ['1.1.1.1']}]}
    source = {'sourceId': uid(i + 20)}
    if mode == 'lite':
        obj['agentRuntime'] = 'cloud-ordinary-976ec26b'
        source.update(protocol='ml1', ingressPort=21000 + i, ingestMode='push_android_lite')
    elif mode == 'pull':
        source.update(protocol='rtsp', port=554, address='8.8.4.4')
    else:
        source.update(protocol='rtmp', port=1935, ingressPort=21000 + i, ingestMode=mode)
        if mode == 'push_rtmp':
            source.update(address='8.8.4.4')
    obj['sources'] = [source]
    return obj


def spec():
    return {'sshCidr': '8.8.8.8/32', 'installations': [row(1, 'pull'), row(2, 'push_rtmp'),
                                                       row(3, 'push_rtmp_link'), row(4, 'lite')]}


class Provision(unittest.TestCase):
    def test_preserve_legacy_and_isolate_lite(self):
        data = spec()
        lite = data['installations'].pop()
        with tempfile.TemporaryDirectory() as tmp:
            legacy = cloudctl.render(data, tmp)
            # Complete fixture output of main 1cd1d79, including modes and shared rules.
            self.assertEqual(hashlib.sha256(json.dumps(legacy, sort_keys=True).encode()).hexdigest(),
                             '21e1973e22e16baa252a6e750b1110e19e8110b83f4a46b6a39aa130fbd987a1')
            data['installations'].append(lite)
            mixed = cloudctl.render(data, tmp)
            self.assertEqual(mixed, cloudctl.render(data, tmp))
            for path, body in legacy.items():
                if path not in ('/etc/monitoria-cloud/network.nft', '/etc/monitoria-cloud/inventory.json'):
                    self.assertEqual(mixed[path], body)
            identity = lite['installationId']
            unit = f'monitoria-lite@{identity}.service'
            system = '/etc/systemd/system/'
            self.assertNotIn(system + f'monitoria-cloud-media-{identity}.service', mixed)
            self.assertIn(unit, mixed[system + f'monitoria-cloud-{identity}.target'][0])
            self.assertIn('--check 10.254.4.2 21004', mixed[system + unit][0])
            self.assertIn('cloud-ordinary-976ec26b', mixed[system + f'monitoria-cloud-agent-{identity}.service'][0])
            public = mixed['/etc/monitoria-cloud/network.nft'][0]
            self.assertIn('tcp dport 21004 dnat to 10.254.4.2:21004', public)
            self.assertIn('oifname "mch4" ct status dnat ip daddr 10.254.4.2 tcp dport 21004', public)
            private = mixed[f'/etc/monitoria-cloud/{identity}/namespace.nft'][0]
            self.assertIn('iifname "mcn4" ip daddr 10.254.4.2 tcp dport 21004', private)
            for denied in ['1935', '8554', '18554']:
                self.assertNotIn(denied, private)
            self.assertFalse(any(path.endswith('gateway.json') for path in mixed))

    def test_conflicts(self):
        for key, value in [('ingressPort', 21002), ('ingressPort', 21003), ('ingressPort', 444),
                           ('ingressPort', 22000), ('ingressPort', '21045'), ('protocol', 'rtmp'),
                           ('port', 9443), ('address', '8.8.4.4'), ('token', 'x')]:
            data = spec()
            data['installations'][-1]['sources'][0][key] = value
            with self.assertRaises(ValueError):
                cloudctl.validate(data)
        data = spec()
        data['installations'][-1]['agentRuntime'] = 'cloud-link-782dd740'
        with self.assertRaises(ValueError):
            cloudctl.validate(data)

    def test_pair_without_media_then_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = spec()
            identity = data['installations'][-1]['installationId']
            (Path(tmp) / 'inventory.json').write_text(json.dumps(data))
            with patch.object(cloudctl, 'ROOT', Path(tmp)), patch.object(cloudctl, 'local_root'), \
                 patch.object(cloudctl, 'verify_agent_runtime', return_value=True), \
                 patch.object(cloudctl, 'firewall'), patch.object(cloudctl, 'call') as call:
                cloudctl.runtime(identity, pair_lite=True)
                call.assert_called_with(['systemctl', 'start', 'monitoria-cloud-agent-' + identity + '.service'])
                self.assertNotIn('monitoria-lite@', str(call.call_args_list))
                with self.assertRaises(ValueError):
                    cloudctl.runtime(data['installations'][0]['installationId'], pair_lite=True)
                cloudctl.runtime(identity, rollback=True)
                call.assert_called_with(['systemctl', 'disable', '--now', 'monitoria-cloud-' + identity + '.target'])

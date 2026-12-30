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

class VisitVolume(unittest.TestCase):
    def paired(self):
        data=spec()
        lite=data['installations'][-1]
        lite['storageGiB']=44
        lite['liteVisit']={'checkout':'00000000-0000-4000-8000-000000000151',
                           'entrance':'00000000-0000-4000-8000-000000000152','kbps':[512,512]}
        return data,lite

    def test_two_camera_storage_and_preflight_agree(self):
        import preflight_vm
        for rates in [[256,512],[512,512],[1024,1024],[1457,3490],[2048,2048]]:
            self.assertEqual(cloudctl.lite_visit_size(rates),preflight_vm.min_volume_gib(rates))
        data,lite=self.paired()
        pair=','.join(cloudctl.lite_pair(lite['liteVisit']))
        with tempfile.TemporaryDirectory() as tmp:
            files=cloudctl.render(data,tmp)
            agent=files[f"/etc/systemd/system/monitoria-cloud-agent-{lite['installationId']}.service"][0]
            self.assertIn('Environment=MONITORIA_RUBI_CLOSURE_CAMERA_IDS='+pair+'\n',agent)
            receiver=files[f"/etc/systemd/system/monitoria-lite@{lite['installationId']}.service"][0]
            self.assertIn('--check 10.254.4.2 21004 '+pair+'\n',receiver)
        import gateway
        ids=pair.split(',')
        cfg={'channels':{'2':{'cameraId':ids[0]},'6':{'cameraId':ids[1]}}}
        gateway.check_pair(cfg,pair)
        for bad in [ids[0],pair+',other',ids[0]+',other',ids[0]+','+ids[0]]:
            with self.assertRaises(ValueError): gateway.check_pair(cfg,bad)

    def test_reject_undersized_legacy_and_malformed_pair(self):
        for size in [1,8,43,44.0,True,4097]:
            data,lite=self.paired()
            lite['storageGiB']=size
            with self.assertRaises(ValueError): cloudctl.validate(data)
        for rate in [[1024,1024],[0,512],[512],[False,1],[1,2,3]]:
            data,lite=self.paired()
            lite['liteVisit']['kbps']=rate
            with self.assertRaises(ValueError): cloudctl.validate(data)
        for mode in ['ordinary','duplicate','other-camera','extra','no-pair']:
            data,lite=self.paired()
            visit=lite['liteVisit']
            if mode=='ordinary': data['installations'][0]['storageGiB']=44
            if mode=='duplicate': visit['checkout']=visit['entrance']
            if mode=='other-camera': visit['checkout']=data['installations'][0]['sources'][0]['sourceId']
            if mode=='extra': visit['other']='unknown'
            if mode=='no-pair': lite.pop('liteVisit')
            with self.assertRaises(ValueError): cloudctl.validate(data)

    def test_halt_before_allocating_if_agent_or_disk_incompatible(self):
        data,lite=self.paired()
        with tempfile.TemporaryDirectory() as name, patch.object(cloudctl,'ROOT',Path(name)), \
             patch.object(cloudctl,'local_root'), patch.object(cloudctl,'call') as call, \
             patch.object(cloudctl.subprocess,'run') as run, patch.object(cloudctl,'lite_disk_check') as disk, \
             patch.object(cloudctl,'verify_agent_runtime',return_value=True), \
             patch.object(cloudctl,'agent_executable',return_value=Path(name)/'agent'):
            run.return_value.returncode=1
            binary=Path(name)/'agent'
            binary.write_bytes(b'camera.set-rtsp')
            with self.assertRaisesRegex(ValueError,'missing_closure'): cloudctl.apply_locked(data)
            call.assert_not_called()
            binary.write_bytes(b'MONITORIA_RUBI_CLOSURE_CAMERA_IDS.camera.set-rtsp.rubi-closure-v1')
            cloudctl.lite_runtime_check(lite)
            disk.side_effect=ValueError('reserve')
            with self.assertRaisesRegex(ValueError,'reserve'): cloudctl.apply_locked(data)
            call.assert_not_called()

    def test_legacy_volumes_cannot_be_upgraded_in_place(self):
        data,lite=self.paired()
        with tempfile.TemporaryDirectory() as name, patch.object(cloudctl,'ROOT',Path(name)), \
             patch.object(cloudctl,'local_root'), patch.object(cloudctl,'call') as call:
            (Path(name)/'inventory.json').write_text(json.dumps(spec()))
            with self.assertRaisesRegex(ValueError,'new_namespace'): cloudctl.apply_locked(data)
            call.assert_not_called()

    def test_pairing_only_until_both_real_ids_are_known(self):
        data,lite=self.paired()
        lite['liteVisit']={'kbps':[512,512]}
        ns=lite['installationId']
        with tempfile.TemporaryDirectory() as name, patch.object(cloudctl,'ROOT',Path(name)), \
             patch.object(cloudctl,'local_root'), patch.object(cloudctl,'call') as call:
            before=cloudctl.render(data,name)
            self.assertIn('ExecStartPre=/usr/bin/false',before[f'/etc/systemd/system/monitoria-lite@{ns}.service'][0])
            self.assertNotIn('CLOSURE_CAMERA_IDS',before[f'/etc/systemd/system/monitoria-cloud-agent-{ns}.service'][0])
            (Path(name)/'inventory.json').write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError,'pair_pending'):
                cloudctl.runtime(ns)
            call.assert_not_called()
            after,_=self.paired()
            with patch.object(cloudctl.subprocess,'run') as run:
                run.return_value.returncode=0
                with self.assertRaisesRegex(ValueError,'stop_pairing_agent'): cloudctl.apply_locked(after)
                run.return_value.returncode=3
                with patch.object(cloudctl,'lite_disk_check',side_effect=ValueError('post_assignment')):
                    with self.assertRaisesRegex(ValueError,'post_assignment'): cloudctl.apply_locked(after)
            call.assert_not_called()

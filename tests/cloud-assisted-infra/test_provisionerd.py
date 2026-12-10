import copy, importlib.util, json, pathlib, sys, tempfile, time, unittest
from unittest import mock
BASE = pathlib.Path(__file__).resolve().parents[2] / 'infra/cloud-assisted'
sys.path.insert(0, str(BASE))
spec = importlib.util.spec_from_file_location('provisionerd', BASE / 'provisionerd.py')
p = importlib.util.module_from_spec(spec); spec.loader.exec_module(p)

SECRET = b'k' * 32
VM = 'datavirtua-01'
def uid(n): return f'00000000-0000-4000-8000-{n:012d}'
POTENGI = uid(900)

def envelope(op='verify', **over):
    now = int(time.time())
    env = {'v': 1, 'jobId': uid(1), 'vmId': VM, 'requestId': uid(2), 'organizationId': uid(3),
           'installationId': None if op == 'provision_rtmp_link' else uid(4), 'operation': op,
           'createdBy': uid(5), 'expectedRevision': 1 if op == 'provision_rtmp_link' else None,
           'args': {'recipientPublicKey': 'B' + 'A' * 86} if op == 'reveal_link' else {},
           'issuedAt': now, 'expiresAt': now + 600}
    env.update(over)
    return env

def settings(protected=()):
    return {'vmId': VM, 'apiBase': p.API_BASE, 'secret': SECRET, 'protected': set(protected), 'publicHost': '45.231.133.85'}

def inventory(n=1):
    return {'sshCidr': '8.8.8.8/32', 'installations': [{
        'installationId': uid(100 + i), 'organizationId': uid(200 + i), 'networkSlot': i + 1, 'storageGiB': 4,
        'backend': [{'host': 'monitoria.cam', 'addresses': ['1.1.1.1']}],
        'sources': [{'sourceId': uid(300 + i), 'protocol': 'rtmp', 'port': 1935, 'ingestMode': 'push_rtmp_link', 'ingressPort': 444 if i == 0 else 21000 + i - 1}]}
        for i in range(n)]}

class EnvelopeTests(unittest.TestCase):
    def test_valid_signed_envelope_accepted(self):
        env = envelope()
        self.assertEqual(p.validate_envelope(env, p.sign_job(env, SECRET), SECRET, VM), env)

    def test_tampering_wrong_vm_expiry_and_unknown_operations_rejected(self):
        env = envelope(); sig = p.sign_job(env, SECRET)
        for mutate in [lambda e: e.update(installationId=uid(9)), lambda e: e.update(operation='shell'),
                       lambda e: e.update(args={'cmd': 'id'}), lambda e: e.update(extra=1)]:
            bad = copy.deepcopy(env); mutate(bad)
            with self.assertRaises(p.JobError): p.validate_envelope(bad, sig, SECRET, VM)
        for bad in [envelope(vmId='other-vm'), envelope(operation='rm'), envelope(args={'x': 1}),
                    envelope(op='provision_rtmp_link', installationId=uid(4)), envelope(installationId=None),
                    envelope(op='provision_rtmp_link', expectedRevision=None), envelope(expectedRevision=2),
                    envelope(expiresAt=int(time.time()) + 3600)]:
            with self.assertRaises(p.JobError) as ctx: p.validate_envelope(bad, p.sign_job(bad, SECRET), SECRET, VM)
            self.assertEqual(ctx.exception.code, 'job_rejected')
        old = envelope(issuedAt=int(time.time()) - 700, expiresAt=int(time.time()) - 10)
        with self.assertRaises(p.JobError) as ctx: p.validate_envelope(old, p.sign_job(old, SECRET), SECRET, VM)
        self.assertEqual(ctx.exception.code, 'job_expired')
        with self.assertRaises(p.JobError): p.validate_envelope(env, p.sign_job(env, b'x' * 32), SECRET, VM)

    def test_canonical_json_matches_typescript_contract(self):
        self.assertEqual(p.canonical({'b': 1, 'a': {'d': None, 'c': 'x'}}), '{"a":{"c":"x","d":null},"b":1}')
        with self.assertRaises(ValueError): p.canonical({'a': 'ação'})
        with self.assertRaises(ValueError): p.canonical({'a': 'x\n'})
        with self.assertRaises(ValueError): p.canonical({'a': 1.5})

class RunOnceTests(unittest.TestCase):
    def run_job(self, env, sig=None, protected=(), extra=None, executor=None, delivery=None):
        sent = []
        extra = extra or {}
        installation = extra.get('installationId', None if env['operation'] == 'provision_rtmp_link' else env['installationId'])
        mac = delivery or p.delivery_mac(env['jobId'], installation, extra.get('pairingCode'), SECRET)
        job = {'envelope': env, 'signature': sig or p.sign_job(env, SECRET), 'installationId': installation, 'delivery': mac, **extra}
        def transport(s, path, body):
            sent.append((path, body)); return {'job': job} if path.endswith('/claim') else {'ok': True}
        with tempfile.TemporaryDirectory() as d:
            ledger = pathlib.Path(d) / 'ledger.json'
            with mock.patch.object(p.cloudctl, 'atomic', lambda path, data, mode=0o600: pathlib.Path(path).write_text(data)):
                first = p.run_once(settings(protected), transport, executor or (lambda e, c, s: {'installationId': e['installationId']}), ledger)
                second = p.run_once(settings(protected), transport, executor or (lambda e, c, s: {}), ledger)
        return first, second, sent, job

    def test_replay_of_same_job_is_rejected_and_secrets_dropped(self):
        env = envelope(op='provision_rtmp_link')
        first, second, sent, job = self.run_job(env, extra={'installationId': uid(4), 'pairingCode': 'ABCD-1234'},
                                                executor=lambda e, c, s: {'installationId': c['installationId']})
        self.assertTrue(first['ok']); self.assertEqual(second, {'jobId': uid(1), 'ok': False, 'errorCode': 'job_rejected'})
        self.assertNotIn('pairingCode', json.dumps(sent))
        self.assertNotIn('pairingCode', job)

    def test_internal_errors_never_leak_text(self):
        def boom(e, c, s): raise RuntimeError('rtmp://secret@host/path')
        first, _, sent, _ = self.run_job(envelope(), executor=boom)
        self.assertEqual(first['errorCode'], 'internal'); self.assertNotIn('secret', json.dumps(sent))

    def test_protected_installation_only_allows_verify(self):
        for op in ['start', 'stop', 'reveal_link']:
            env = envelope(op=op, installationId=POTENGI)
            with self.assertRaises(p.JobError): p.execute(env, {}, settings([POTENGI]))
        with self.assertRaises(p.JobError):
            p.op_provision(envelope(op='provision_rtmp_link'), {'installationId': POTENGI, 'pairingCode': 'ABCDEF'}, settings([POTENGI]))

    def test_mismatched_server_installation_rejected(self):
        first, _, _, _ = self.run_job(envelope(), extra={'installationId': uid(77)})
        self.assertEqual(first['errorCode'], 'installation_mismatch')

    def test_delivery_mac_binds_installation_and_pairing_code(self):
        env = envelope(op='provision_rtmp_link')
        good = p.delivery_mac(env['jobId'], uid(4), 'MTR-AAAA', SECRET)
        first, _, _, _ = self.run_job(env, extra={'installationId': uid(4), 'pairingCode': 'MTR-BBBB'}, delivery=good,
                                      executor=lambda e, c, s: self.fail('must not execute'))
        self.assertEqual(first['errorCode'], 'job_rejected')
        first, _, _, _ = self.run_job(env, extra={'installationId': uid(8), 'pairingCode': 'MTR-AAAA'}, delivery=good,
                                      executor=lambda e, c, s: self.fail('must not execute'))
        self.assertEqual(first['errorCode'], 'job_rejected')

    def test_failed_completion_is_retried_as_generic_failure(self):
        sent = []
        env = envelope(); job = {'envelope': env, 'signature': p.sign_job(env, SECRET), 'installationId': uid(4),
                                 'delivery': p.delivery_mac(env['jobId'], uid(4), None, SECRET)}
        def transport(s, path, body):
            sent.append(body)
            if path.endswith('/claim'): return {'job': job}
            if len(sent) == 2: raise OSError('HTTP 400')
            return {'ok': True}
        with tempfile.TemporaryDirectory() as d, mock.patch.object(p.cloudctl, 'atomic', lambda path, data, mode=0o600: pathlib.Path(path).write_text(data)):
            p.run_once(settings(), transport, lambda e, c, s: {'installationId': uid(4)}, pathlib.Path(d) / 'l.json')
        self.assertEqual(sent[-1], {'jobId': uid(1), 'ok': False, 'errorCode': 'internal'})

    def test_heartbeat_without_timezone_is_dropped_and_aware_is_utc(self):
        for raw, expected in [('2026-11-17T10:00:00', None), ('2026-11-17T10:00:00-03:00', '2026-11-17T13:00:00+00:00'), ('nope', None)]:
            child = mock.Mock(stdout=json.dumps({'status': {'lastHeartbeatAt': raw}}).encode())
            with mock.patch.object(p.subprocess, 'run', return_value=child):
                self.assertEqual(p.verification(uid(4))['lastHeartbeatAt'], expected)

class InventoryTests(unittest.TestCase):
    def test_new_tenant_appended_without_touching_existing_rows(self):
        spec = inventory(2); before = copy.deepcopy(spec)
        row = p.build_link_row(spec, uid(5), uid(6))
        self.assertEqual(spec, before)
        self.assertEqual(row['networkSlot'], 3); self.assertEqual(row['sources'][0]['ingressPort'], 21001)
        # Regressão real Mercado Teste (18/11): volume de 4 GiB faz
        # o orçamento do vídeo zerar; novas instalações devem prever ring.
        self.assertEqual(row['storageGiB'], 7)
        self.assertGreater(row['storageGiB'], 6)
        self.assertNotIn('address', row['sources'][0]); self.assertEqual(row['backend'], spec['installations'][0]['backend'])
        revised = copy.deepcopy(spec); revised['installations'].append(row)
        p.cloudctl.validate(revised)
        self.assertEqual(revised['installations'][:2], before['installations'])

    def test_capacity_scales_beyond_old_pilot_limits(self):
        spec = inventory(12)  # 48 GiB and more than six installations.
        self.assertEqual(p.cloudctl.validate(spec), spec)
        new = p.build_link_row(spec, uid(5), uid(6))
        p.cloudctl.validate(spec | {'installations': spec['installations'] + [new]})
        gib = p.cloudctl.GIB
        ready = p.cloudctl.capacity_status(spec, 8*gib, 16*gib, 100*gib, 8, 2.0)
        self.assertTrue(ready['canProvision'])
        with mock.patch.object(p.cloudctl, 'current_capacity', return_value=ready):
            self.assertEqual(p.capacity_check(spec), ready)

    def test_capacity_warns_and_blocks_real_resource_exhaustion(self):
        spec = inventory(12)
        gib = p.cloudctl.GIB
        warn = p.cloudctl.capacity_status(spec, 3*gib, 16*gib, 35*gib, 8, 5.0)
        self.assertTrue(warn['canProvision'])
        self.assertEqual(set(warn['warnings']), {'disk_upgrade', 'memory_upgrade', 'cpu_upgrade'})
        for mem, disk, load, reason in [
            (1, 100, 1, 'memory_reserve'), (8, 26, 1, 'disk_reserve'),
            (8, 100, 6, 'cpu_load')]:
            blocked = p.cloudctl.capacity_status(spec, mem*gib, 16*gib, disk*gib, 8, load)
            self.assertIn(reason, blocked['blocked'])
            with mock.patch.object(p.cloudctl, 'current_capacity', return_value=blocked):
                with self.assertRaises(p.JobError) as ctx: p.capacity_check(spec)
                self.assertEqual(ctx.exception.code, 'capacity_unavailable')
        full = p.cloudctl.capacity_status(inventory(200), 8*gib, 16*gib, 100*gib, 8, 2)
        self.assertIn('network_slots_exhausted', full['blocked'])

    def test_link_relay_is_created_once_and_never_rotated(self):
        row = inventory(1)['installations'][0]
        with tempfile.TemporaryDirectory() as d, mock.patch.object(p.cloudctl, 'ROOT', pathlib.Path(d)), \
                mock.patch.object(p.cloudctl, 'atomic', lambda path, data, mode=0o600: (pathlib.Path(path).parent.mkdir(parents=True, exist_ok=True), pathlib.Path(path).write_text(data))):
            p.ensure_link_relay(row); first = (pathlib.Path(d) / row['installationId'] / 'relay.json').read_text()
            p.ensure_link_relay(row); self.assertEqual(first, (pathlib.Path(d) / row['installationId'] / 'relay.json').read_text())
            config = json.loads(first)
            self.assertEqual(len(p.link_paths(config)), 1); self.assertFalse(config['api']); self.assertFalse(config['hls'])

class PinnedAgentProvisionTests(unittest.TestCase):
    def test_provision_refuses_before_any_change_without_pinned_agent(self):
        env = envelope(op='provision_rtmp_link')
        with mock.patch.object(p.cloudctl, 'verify_agent_runtime', return_value=False) as check, \
                mock.patch.object(p, 'current_inventory', return_value=inventory(1)), \
                mock.patch.object(p.cloudctl, 'apply', side_effect=AssertionError('apply called')), \
                mock.patch.object(p, 'ensure_link_relay', side_effect=AssertionError('relay written')):
            with self.assertRaises(p.JobError) as ctx:
                p.op_provision(env, {'installationId': uid(4), 'pairingCode': 'MTR-AAAA-BBBB'}, settings([POTENGI]))
        self.assertEqual(ctx.exception.code, 'agent_artifact_unavailable')
        check.assert_called_once_with('cloud-link-782dd740')

    def test_new_rows_always_pin_the_manual_rtsp_agent(self):
        row = p.build_link_row(inventory(1), uid(5), uid(6))
        self.assertEqual(row['storageGiB'], 7)
        self.assertEqual(row['agentRuntime'], 'cloud-link-782dd740')
        self.assertIn(row['agentRuntime'], p.cloudctl.AGENT_RUNTIMES)


class VerifyTests(unittest.TestCase):
    def test_verify_never_reconfigures_legacy_or_protected_agents(self):
        spec = inventory(1); row = spec['installations'][0]
        row['sources'][0] = {'sourceId': uid(300), 'protocol': 'rtmp', 'port': 1935, 'address': '8.8.4.4', 'ingestMode': 'push_rtmp', 'ingressPort': 444}
        env = envelope(installationId=row['installationId'], organizationId=row['organizationId'])
        with mock.patch.object(p, 'current_inventory', return_value=spec), mock.patch.object(p, 'target_active', return_value=True), \
                mock.patch.object(p, 'verification', return_value={}), mock.patch.object(p, 'ipc', side_effect=AssertionError('ipc called')):
            self.assertEqual(p.op_verify(env, {}, settings())['installationId'], row['installationId'])
            link = inventory(1)
            self.assertIn('verification', p.op_verify(envelope(installationId=uid(100), organizationId=uid(200)), {}, settings([uid(100)])))
            with mock.patch.object(p, 'current_inventory', return_value=link):
                self.assertIn('verification', p.op_verify(envelope(installationId=uid(100), organizationId=uid(200)), {}, settings([uid(100)])))
        with mock.patch.object(p, 'current_inventory', return_value=spec):
            with self.assertRaises(p.JobError): p.op_verify(envelope(installationId=row['installationId']), {}, settings())


class SettingsTests(unittest.TestCase):
    def load(self, config, bypass=None):
        with tempfile.TemporaryDirectory() as d:
            d = pathlib.Path(d)
            (d / 'c.json').write_text(json.dumps(config)); (d / 'k').write_text('k' * 43)
            if bypass: (d / 'b').write_text(bypass)
            for f in d.iterdir(): f.chmod(0o600)
            with mock.patch.object(p.cloudctl, 'local_root'), mock.patch.object(p, 'CONFIG', d / 'c.json'), \
                    mock.patch.object(p, 'KEY', d / 'k'), mock.patch.object(p, 'PREVIEW_BYPASS', d / 'b'), \
                    mock.patch.object(p.os, 'getuid', return_value=0), mock.patch.object(pathlib.Path, 'stat', lambda self, **k: mock.Mock(st_uid=0, st_mode=0o100600)):
                return p.load_settings()

    def test_protection_required_and_api_base_allowlisted(self):
        ok = {'vmId': VM, 'protectedInstallations': [POTENGI]}
        self.assertEqual(self.load(ok)['apiBase'], p.API_BASE)
        for bad in [{'vmId': VM}, {'vmId': VM, 'protectedInstallations': []}, {**ok, 'apiBase': 'https://evil.example'},
                    {**ok, 'apiBase': 'http://monitoria.cam'}, {**ok, 'apiBase': 'https://monitoria-x.vercel.app'}, {**ok, 'extra': 1}]:
            with self.assertRaises((ValueError, OSError)): self.load(bad, 'a' * 32)
        preview = {**ok, 'apiBase': 'https://monitoria-git-feature-ithiels-projects.vercel.app'}
        self.assertEqual(self.load(preview, 'a' * 32)['previewBypass'], 'a' * 32)
        with self.assertRaises((ValueError, OSError)): self.load(preview)


class SealTests(unittest.TestCase):
    def test_sealed_link_roundtrip_when_cryptography_available(self):
        try:
            from cryptography.hazmat.primitives.asymmetric import ec
            from cryptography.hazmat.primitives import hashes
            from cryptography.hazmat.primitives.kdf.hkdf import HKDF
            from cryptography.hazmat.primitives.ciphers.aead import AESGCM
            from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
        except ImportError:
            self.skipTest('cryptography not installed')
        import base64
        browser = ec.generate_private_key(ec.SECP256R1())
        pub = base64.urlsafe_b64encode(browser.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)).decode().rstrip('=')
        sealed = p.seal_for_browser('rtmp://45.231.133.85:21000/live/' + 'a' * 43, pub, uid(1))
        d = lambda s: base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))
        peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), d(sealed['epk']))
        key = HKDF(algorithm=hashes.SHA256(), length=32, salt=uid(1).encode(), info=b'monitoria-cloud-link/v1').derive(browser.exchange(ec.ECDH(), peer))
        self.assertTrue(AESGCM(key).decrypt(d(sealed['iv']), d(sealed['ct']), uid(1).encode()).decode().endswith('a' * 43))

if __name__ == '__main__':
    unittest.main()

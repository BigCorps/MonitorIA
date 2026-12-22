#!/usr/bin/env python3
"""MonitorIA outbound provisioner for the dedicated DataVirtua VM.

Security model (see docs/operations/CLOUD-SELF-SERVICE-HANDOFF.md):
- Outbound HTTPS polling only. No listening socket, no SSH, no remote shell.
- Every request is HMAC-signed (method, path, VM, time, nonce, body hash).
- Every job is an HMAC-signed canonical envelope created when an authenticated
  operator queued it; the VM re-verifies signature, VM id, expiry and replay.
- Closed allowlist of operations mapped to the existing pilot tooling
  (cloudctl.py, write-source.py, runtime-ipc.py, verify-installation.py).
- Only the target installation is touched. Protected installations (e.g. the
  Potengi pilot) accept read-only verification only.
- Secrets (pairing code, RTMP link) never reach argv, logs or the job result in
  clear text. The RTMP link is only returned sealed to the operator's
  ephemeral browser key (ECDH P-256 + HKDF-SHA256 + AES-256-GCM).
"""
import argparse
import base64
import copy
import datetime
import fcntl
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
from urllib.parse import urlsplit
import subprocess
import sys
import time
import urllib.request
import uuid

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
import cloudctl  # noqa: E402  (pilot tooling installed alongside)


def _load(name, filename):
    spec = importlib.util.spec_from_file_location(name, BASE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


source_writer = _load('source_writer', 'write-source.py')
runtime_ipc = _load('runtime_ipc', 'runtime-ipc.py')

PROTOCOL_VERSION = 1
OPERATIONS = ('provision_rtmp_link', 'provision_rtsp_pull', 'verify', 'start', 'stop', 'reveal_link')
PROTECTED_ALLOWED = ('verify',)
JOB_TTL = 15 * 60
CONFIG = Path('/etc/monitoria-cloud/provisioner.json')
KEY = Path('/etc/monitoria-cloud/provisioner.key')
# Optional, only for validating on a protected Vercel Preview before production.
PREVIEW_BYPASS = Path('/etc/monitoria-cloud/vercel-preview-bypass.key')
PREVIEW_RE = re.compile(r'^https://monitoria-[a-z0-9-]{1,60}-ithiels-projects\.vercel\.app$')
LEDGER = Path('/var/lib/monitoria-cloud-provisioner/ledger.json')
LOCK = Path('/run/lock/monitoria-cloud-provisioner.lock')
API_BASE = 'https://monitoria.cam'
MAX_RESPONSE = 64 * 1024
# Agent 1.0.6 official build ignores manualRtspUrl in its v1.0.2 runtime override;
# new link-mode tenants must run the pinned pilot v2 (see cloudctl.AGENT_RUNTIMES).
CLOUD_AGENT_RUNTIME = 'cloud-link-782dd740'
LINK_PATH = re.compile(r'live/[A-Za-z0-9_-]{43}')
UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
VM_RE = re.compile(r'^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$')
B64URL_KEY = re.compile(r'^[A-Za-z0-9_-]{87}$')


class JobError(Exception):
    """Carries only an allowlisted error code; never free text."""

    def __init__(self, code, result=None):
        super().__init__(code)
        self.code = code
        self.result = result or {}


# ---------------------------------------------------------------- protocol --

def _printable(value):
    if isinstance(value, str):
        if any(ord(c) < 0x20 or ord(c) > 0x7e for c in value):
            raise ValueError('non_ascii')
    elif isinstance(value, dict):
        for key, item in value.items():
            _printable(key); _printable(item)
    elif isinstance(value, list):
        for item in value:
            _printable(item)
    elif isinstance(value, float):
        raise ValueError('non_integer')


def canonical(value):
    _printable(value)
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True)


def subkey(secret, purpose):
    return hmac.new(secret, f'monitoria-cloud-provisioner/v1/{purpose}'.encode(), hashlib.sha256).digest()


def sign_job(envelope, secret):
    return hmac.new(subkey(secret, 'job'), canonical(envelope).encode(), hashlib.sha256).hexdigest()


def sign_request(method, path, vm_id, timestamp, nonce, body, secret):
    payload = '\n'.join([method.upper(), path, vm_id, str(timestamp), nonce, hashlib.sha256(body).hexdigest()])
    return hmac.new(subkey(secret, 'request'), payload.encode(), hashlib.sha256).hexdigest()


def delivery_mac(job_id, installation_id, pairing_code, secret):
    code_hash = '-' if pairing_code is None else hashlib.sha256(pairing_code.encode()).hexdigest()
    payload = '\n'.join([job_id, installation_id or '-', code_hash])
    return hmac.new(subkey(secret, 'delivery'), payload.encode(), hashlib.sha256).hexdigest()


def is_uuid(value):
    return isinstance(value, str) and bool(UUID_RE.fullmatch(value))


def validate_envelope(envelope, signature, secret, vm_id, now=None):
    """Strict mirror of jobEnvelopeSchema + verifyJob in provisioner-protocol.ts."""
    now = int(time.time()) if now is None else now
    fields = {'v', 'jobId', 'vmId', 'requestId', 'organizationId', 'installationId', 'createdBy', 'expectedRevision', 'operation', 'args', 'issuedAt', 'expiresAt'}
    if not isinstance(envelope, dict) or set(envelope) != fields:
        raise JobError('job_rejected')
    if not isinstance(signature, str) or not re.fullmatch(r'[a-f0-9]{64}', signature):
        raise JobError('job_rejected')
    if not hmac.compare_digest(sign_job(envelope, secret), signature):
        raise JobError('job_rejected')
    if envelope['v'] != PROTOCOL_VERSION or envelope['vmId'] != vm_id or envelope['operation'] not in OPERATIONS:
        raise JobError('job_rejected')
    for key in ('jobId', 'requestId', 'organizationId', 'createdBy'):
        if not is_uuid(envelope[key]):
            raise JobError('job_rejected')
    provision = envelope['operation'] in ('provision_rtmp_link', 'provision_rtsp_pull')
    if provision != (envelope['installationId'] is None):
        raise JobError('job_rejected')
    revision = envelope['expectedRevision']
    if provision != (revision is not None) or (provision and (type(revision) is not int or revision < 0)):
        raise JobError('job_rejected')
    if not provision and not is_uuid(envelope['installationId']):
        raise JobError('job_rejected')
    args = envelope['args']
    if envelope['operation'] == 'reveal_link':
        if not isinstance(args, dict) or set(args) != {'recipientPublicKey'} or not B64URL_KEY.fullmatch(str(args['recipientPublicKey'])):
            raise JobError('job_rejected')
    elif envelope['operation'] == 'provision_rtsp_pull':
        if not isinstance(args, dict) or set(args) != {'sealedSource'}:
            raise JobError('job_rejected')
        source = args['sealedSource']
        if (not isinstance(source, dict) or set(source) != {'v', 'iv', 'ct'}
                or source['v'] != 1 or not isinstance(source['iv'], str)
                or not re.fullmatch(r'[A-Za-z0-9_-]{16}', source['iv'])
                or not isinstance(source['ct'], str)
                or not re.fullmatch(r'[A-Za-z0-9_-]{24,4096}', source['ct'])):
            raise JobError('job_rejected')
    elif args != {}:
        raise JobError('job_rejected')
    issued, expires = envelope['issuedAt'], envelope['expiresAt']
    if type(issued) is not int or type(expires) is not int or not 0 < expires - issued <= JOB_TTL:
        raise JobError('job_rejected')
    if now > expires or now < issued - 120:
        raise JobError('job_expired')
    return envelope


# ------------------------------------------------------------------ ledger --

def ledger_seen(job_id, ledger=LEDGER):
    try:
        return job_id in json.loads(Path(ledger).read_text())
    except (OSError, ValueError):
        return False


def ledger_add(job_id, ledger=LEDGER):
    ledger = Path(ledger)
    try:
        seen = json.loads(ledger.read_text())
    except (OSError, ValueError):
        seen = []
    seen = [x for x in seen if x != job_id][-499:] + [job_id]
    ledger.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    cloudctl.atomic(ledger, json.dumps(seen) + '\n')


# -------------------------------------------------------------- inventory --

def current_inventory():
    return cloudctl.validate(json.loads((cloudctl.ROOT / 'inventory.json').read_text()))


def find_row(spec, installation_id):
    return next((r for r in spec['installations'] if r['installationId'] == installation_id), None)


def build_link_row(spec, installation_id, organization_id, backends=None, runtime=CLOUD_AGENT_RUNTIME):
    """Same shape prepare-inventory.py creates for push_rtmp_link, no camera IP."""
    used_slots = {r['networkSlot'] for r in spec['installations']}
    used_ports = {s.get('ingressPort') for r in spec['installations'] for s in r['sources']}
    slot = next((n for n in range(1, 201) if n not in used_slots), None)
    port = next((p for p in [444, *range(21000, 22000)] if p not in used_ports), None)
    if slot is None or port is None:
        raise JobError('capacity_unavailable')
    if backends is None:
        if not spec['installations']:
            raise JobError('inventory_rejected')
        # Reuse the already verified, pinned backend set; no runtime DNS here.
        backends = copy.deepcopy(spec['installations'][0]['backend'])
    return {
        'installationId': installation_id,
        'organizationId': organization_id,
        'agentRuntime': runtime,
        'networkSlot': slot,
        # O Agent v1.0.6 reserva 4 GiB para acontecimentos e precisa de
        # ~6 GiB livres para preservar segmentos de vídeo. Com 4 GiB
        # o videoBudgetBytes fica em ZERO e nenhum clipe é produzido.
        # 7 GiB garante uma reserva operacional para o ring; o host
        # valida espaço livre real e reserva operacional antes de admitir.
        'storageGiB': cloudctl.NEW_INSTALLATION_GIB,
        'backend': backends,
        'sources': [{'sourceId': str(uuid.uuid4()), 'protocol': 'rtmp', 'port': 1935,
                     'ingestMode': 'push_rtmp_link', 'ingressPort': port}],
    }


def capacity_check(spec):
    capacity = cloudctl.current_capacity(spec)
    if not capacity['canProvision']:
        print('MonitorIA capacity: '+','.join(capacity['blocked']), file=sys.stderr)
        raise JobError('capacity_unavailable')
    return capacity


# ------------------------------------------------------------ local tools --

def relay_path(identity):
    return cloudctl.ROOT / identity / 'relay.json'


def ensure_link_relay(row):
    """Create the exact-path RTMP capability once; never rotate implicitly."""
    target = relay_path(row['installationId'])
    if target.exists():
        config = json.loads(target.read_text())
        if len(link_paths(config)) != 1:
            raise JobError('link_unavailable')
        return
    path = 'live/' + secrets.token_urlsafe(32)
    config = source_writer.push_link_media_config(row['sources'][0], path, row['networkSlot'])
    cloudctl.atomic(target, json.dumps(config, sort_keys=True) + '\n')


def link_paths(config):
    return [p for p, s in config.get('paths', {}).items() if s.get('source') == 'publisher' and LINK_PATH.fullmatch(p)]


def ipc(identity, request, timeout=150):
    """Runs runtime-ipc's sanitized CHILD as the tenant user in its namespace.
    Secrets travel on stdin only."""
    result = subprocess.run(
        ['ip', 'netns', 'exec', 'mc-' + identity, 'runuser', '-u', cloudctl.linux_user(identity), '--',
         'python3', '-c', runtime_ipc.CHILD, '/var/lib/monitoria-cloud/' + identity + '/state'],
        input=json.dumps(request).encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout)
    if result.returncode:
        return None
    try:
        return json.loads(result.stdout.decode().strip().splitlines()[-1])
    except (ValueError, IndexError):
        return None


def verification(identity):
    child = subprocess.run([sys.executable, str(BASE / 'verify-installation.py'), '--installation', identity],
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=90)
    try:
        report = json.loads(child.stdout)
    except ValueError:
        report = {}
    status = report.get('status') or {}
    heartbeat = status.get('lastHeartbeatAt')
    try:
        parsed = datetime.datetime.fromisoformat(str(heartbeat).replace('Z', '+00:00')) if heartbeat else None
        # Only timezone-aware values, normalized to UTC (server schema requires an offset).
        heartbeat = parsed.astimezone(datetime.timezone.utc).isoformat() if parsed and parsed.tzinfo else None
    except ValueError:
        heartbeat = None
    running = status.get('camerasRunning')
    return {
        'isolatedFirewall': report.get('isolatedFirewall') is True,
        'persistentMount': report.get('persistentMount') is True,
        'ipc': report.get('ipc') is True,
        'backendTls': bool(report.get('tls')) and all(x.get('ok') is True for x in report.get('tls', [])),
        'paired': status.get('paired') if isinstance(status.get('paired'), bool) else None,
        'camerasRunning': running if type(running) is int and 0 <= running <= 64 else None,
        'lastHeartbeatAt': heartbeat,
    }


def target_active(identity):
    return subprocess.run(['systemctl', 'is-active', '--quiet', 'monitoria-cloud-' + identity + '.target']).returncode == 0


def wait_for_ipc(identity, seconds=90):
    endpoint = Path('/var/lib/monitoria-cloud/' + identity + '/state/ipc.json')
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if endpoint.is_file():
            return True
        time.sleep(3)
    return False


def seal_for_browser(plaintext, recipient_b64, job_id):
    """ECDH P-256 + HKDF-SHA256 + AES-256-GCM; mirrors WebCrypto in the console."""
    try:
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        from cryptography.hazmat.primitives.kdf.hkdf import HKDF
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    except ImportError:
        raise JobError('crypto_unavailable')
    raw = base64.urlsafe_b64decode(recipient_b64 + '=')
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    ephemeral = ec.generate_private_key(ec.SECP256R1())
    shared = ephemeral.exchange(ec.ECDH(), peer)
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=job_id.encode(), info=b'monitoria-cloud-link/v1').derive(shared)
    iv = os.urandom(12)
    ciphertext = AESGCM(key).encrypt(iv, plaintext.encode(), job_id.encode())
    b64 = lambda data: base64.urlsafe_b64encode(data).decode().rstrip('=')
    return {'epk': b64(ephemeral.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)),
            'iv': b64(iv), 'ct': b64(ciphertext)}



def decode_rtsp_source(envelope, secret):
    """Reject tampering, DNS rebinding/private IPs and malformed URLs.
    Never expose the plaintext through stdout, stderr or job result.
    """
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except ImportError:
        raise JobError('crypto_unavailable')
    sealed = envelope['args']['sealedSource']
    try:
        iv = base64.urlsafe_b64decode(sealed['iv'] + '=' * (-len(sealed['iv']) % 4))
        ct = base64.urlsafe_b64decode(sealed['ct'] + '=' * (-len(sealed['ct']) % 4))
        if len(iv) != 12 or not 16 < len(ct) <= 3072:
            raise ValueError('invalid_ciphertext')
        key = hmac.new(secret, b'monitoria-cloud-provisioner/v1/rtsp-source-aes256gcm', hashlib.sha256).digest()
        aad = ('monitoria-cloud-rtsp-source/v1:' + envelope['jobId'] + ':' + envelope['requestId']).encode('ascii')
        plain = AESGCM(key).decrypt(iv, ct, aad).decode('ascii')
        if not 13 <= len(plain) <= 1024 or any(ord(ch) < 33 or ord(ch) > 126 for ch in plain) or chr(92) in plain:
            raise ValueError('invalid_source')
        parsed = urlsplit(plain)
        if parsed.scheme != 'rtsp' or parsed.fragment or not parsed.hostname:
            raise ValueError('invalid_source')
        port = parsed.port or 554
        if port not in (554, 8554):
            raise ValueError('invalid_port')
        # Resolve only once, pin the single public IPv4 in the allowlisted
        # tenant firewall, then use that numeric endpoint in MediaMTX.
        answers = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)
        addresses = {cloudctl.public_v4(answer[4][0]) for answer in answers}
        if len(addresses) != 1:
            raise ValueError('dns_mixed')
        address = next(iter(addresses))
        source = {'sourceId': str(uuid.uuid4()), 'protocol': 'rtsp', 'address': address, 'port': port}
        pinned = source_writer.pinned_url(plain, source, resolver=lambda *a, **kw: answers)
        return source, pinned
    except (ValueError, KeyError, TypeError, UnicodeError, socket.gaierror, OverflowError):
        raise JobError('job_rejected')


def op_provision_rtsp(envelope, context, settings):
    """One new isolated installation; existing tenants are never rewritten."""
    installation_id, pairing_code = context.get('installationId'), context.get('pairingCode')
    if not is_uuid(installation_id) or not isinstance(pairing_code, str) or not 6 <= len(pairing_code) <= 64:
        raise JobError('job_rejected')
    if installation_id in settings['protected']:
        raise JobError('job_rejected')
    spec = current_inventory()
    if find_row(spec, installation_id) is not None:
        raise JobError('installation_mismatch')
    runtime = 'cloud-ordinary-976ec26b' if settings.get('ordinaryAuto') else CLOUD_AGENT_RUNTIME
    if not cloudctl.verify_agent_runtime(runtime):
        raise JobError('agent_artifact_unavailable')
    capacity_check(spec)
    source, pinned_url = decode_rtsp_source(envelope, settings['secret'])
    new_row = build_link_row(spec, installation_id, envelope['organizationId'], runtime=runtime)
    new_row['sources'] = [source]
    revised = copy.deepcopy(spec)
    revised['installations'].append(new_row)
    try:
        cloudctl.validate(revised)
        cloudctl.apply(revised)
    except (ValueError, OSError, subprocess.CalledProcessError):
        raise JobError('apply_failed')
    # A source with credentials is stored only in the new tenant's root-owned
    # relay file (0600), as a credential-fed MediaMTX service.
    try:
        relay = relay_path(installation_id)
        if relay.exists():
            raise ValueError('relay_already_exists')
        config = source_writer.media_config({source['sourceId']: pinned_url})
        cloudctl.atomic(relay, json.dumps(config, sort_keys=True) + '\n')
    except (ValueError, OSError):
        raise JobError('apply_failed')
    result = {'installationId': installation_id, 'sourceReady': True}
    try:
        cloudctl.runtime(installation_id)
    except (ValueError, OSError, subprocess.CalledProcessError):
        raise JobError('runtime_failed', result)
    result['runtimeActive'] = True
    if not wait_for_ipc(installation_id):
        raise JobError('runtime_failed', result)
    checks = verification(installation_id)
    if checks['paired'] is not True:
        response = ipc(installation_id, {'command': 'pair', 'payload': {
            'code': pairing_code, 'apiBaseUrl': API_BASE, 'agentName': 'MonitorIA cloud ' + installation_id}})
        if not response or response.get('ok') is not True:
            raise JobError('pairing_failed', result)
        if is_uuid(response.get('agentId')):
            result['agentId'] = response['agentId']
        checks = verification(installation_id)
    result['verification'] = checks
    return result


# -------------------------------------------------------------- operations --

def op_provision(envelope, context, settings):
    installation_id, pairing_code = context.get('installationId'), context.get('pairingCode')
    if not is_uuid(installation_id) or not isinstance(pairing_code, str) or not 6 <= len(pairing_code) <= 64:
        raise JobError('job_rejected')
    if installation_id in settings['protected']:
        raise JobError('job_rejected')
    spec = current_inventory()
    row = find_row(spec, installation_id)
    runtime = 'cloud-ordinary-976ec26b' if settings.get('ordinaryAuto') else CLOUD_AGENT_RUNTIME
    if not cloudctl.verify_agent_runtime(runtime):
        raise JobError('agent_artifact_unavailable')  # Before any inventory/volume change.
    if row is None:
        capacity_check(spec)
        row = build_link_row(spec, installation_id, envelope['organizationId'], runtime=runtime)
        revised = copy.deepcopy(spec)
        revised['installations'].append(row)
        try:
            cloudctl.validate(revised)
            cloudctl.apply(revised)  # Never removes or edits existing tenants.
        except (ValueError, OSError, subprocess.CalledProcessError):
            raise JobError('apply_failed')
    elif (row['organizationId'] != envelope['organizationId'] or row['sources'][0].get('ingestMode') != 'push_rtmp_link'
          or row.get('agentRuntime') not in (CLOUD_AGENT_RUNTIME, 'cloud-ordinary-976ec26b')):
        raise JobError('installation_mismatch')
    ensure_link_relay(row)
    result = {'installationId': installation_id, 'linkReady': True}
    if not target_active(installation_id):
        try:
            cloudctl.runtime(installation_id)
        except (ValueError, OSError, subprocess.CalledProcessError):
            raise JobError('runtime_failed', result)
    result['runtimeActive'] = True
    if not wait_for_ipc(installation_id):
        raise JobError('runtime_failed', result)
    checks = verification(installation_id)
    if checks['paired'] is not True:
        response = ipc(installation_id, {'command': 'pair', 'payload': {
            'code': pairing_code, 'apiBaseUrl': API_BASE, 'agentName': 'MonitorIA cloud ' + installation_id}})
        if not response or response.get('ok') is not True:
            raise JobError('pairing_failed', result)
        if is_uuid(response.get('agentId')):
            result['agentId'] = response['agentId']
        checks = verification(installation_id)
    result['verification'] = checks
    return result


def op_verify(envelope, context, settings):
    identity = envelope['installationId']
    spec = current_inventory()
    row = find_row(spec, identity)
    if row is None or row['organizationId'] != envelope['organizationId']:
        raise JobError('unknown_installation')
    result = {'installationId': identity, 'runtimeActive': target_active(identity)}
    link_mode = row['sources'][0].get('ingestMode') == 'push_rtmp_link' and relay_path(identity).is_file()
    rtsp_mode = row['sources'][0].get('protocol') == 'rtsp' and relay_path(identity).is_file()
    # Protected pilots keep read-only verification, without Agent changes.
    if result['runtimeActive'] and (link_mode or rtsp_mode) and identity not in settings['protected']:
        paths = link_paths(json.loads(relay_path(identity).read_text())) if link_mode else ['stream0']
        if len(paths) == 1:
            response = ipc(identity, {'command': 'discovery.configure', 'payload': {
                'username': 'bridge', 'password': '', 'manualRtspUrl': 'rtsp://10.253.0.1:8554/' + paths[0], 'channels': [1]}})
            if response and response.get('ok') is True:
                result['connectedCameras'] = min(64, int(response.get('connected', 0)) + int(response.get('alreadyConnected', 0)))
                cameras = [c for c in response.get('connectedCameraIds', []) if is_uuid(c)]
                if cameras:
                    result['cameraId'] = cameras[0]
    result['verification'] = verification(identity)
    return result


def op_runtime(envelope, context, settings, stop):
    identity = envelope['installationId']
    if identity in settings['protected']:
        raise JobError('job_rejected')
    row = find_row(current_inventory(), identity)
    if row is None or row['organizationId'] != envelope['organizationId']:
        raise JobError('unknown_installation')
    try:
        cloudctl.runtime(identity, rollback=stop)  # Only this tenant's target.
    except (ValueError, OSError, subprocess.CalledProcessError):
        raise JobError('runtime_failed')
    return {'installationId': identity, 'runtimeActive': target_active(identity)}


def op_reveal(envelope, context, settings):
    identity = envelope['installationId']
    if identity in settings['protected']:
        raise JobError('job_rejected')
    row = find_row(current_inventory(), identity)
    if row is None or row['organizationId'] != envelope['organizationId']:
        raise JobError('unknown_installation')
    source = row['sources'][0]
    if source.get('ingestMode') != 'push_rtmp_link' or not relay_path(identity).is_file():
        raise JobError('link_unavailable')
    paths = link_paths(json.loads(relay_path(identity).read_text()))
    if len(paths) != 1:
        raise JobError('link_unavailable')
    url = f"rtmp://{settings['publicHost']}:{source['ingressPort']}/{paths[0]}"
    return {'installationId': identity, 'sealedLink': seal_for_browser(url, envelope['args']['recipientPublicKey'], envelope['jobId'])}


def execute(envelope, context, settings):
    operation = envelope['operation']
    if envelope['installationId'] in settings['protected'] and operation not in PROTECTED_ALLOWED:
        raise JobError('job_rejected')
    if operation == 'provision_rtmp_link':
        return op_provision(envelope, context, settings)
    if operation == 'provision_rtsp_pull':
        return op_provision_rtsp(envelope, context, settings)
    if operation == 'verify':
        return op_verify(envelope, context, settings)
    if operation in ('start', 'stop'):
        return op_runtime(envelope, context, settings, operation == 'stop')
    if operation == 'reveal_link':
        return op_reveal(envelope, context, settings)
    raise JobError('job_rejected')


# -------------------------------------------------------------------- HTTP --

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # Never follow redirects (would forward signed headers or downgrade).


OPENER = urllib.request.build_opener(_NoRedirect)


def post(settings, path, body_obj):
    body = json.dumps(body_obj, separators=(',', ':')).encode()
    timestamp = int(time.time())
    nonce = secrets.token_urlsafe(24)
    signature = sign_request('POST', path, settings['vmId'], timestamp, nonce, body, settings['secret'])
    request = urllib.request.Request(settings['apiBase'] + path, data=body, method='POST', headers={
        'Content-Type': 'application/json', 'User-Agent': 'monitoria-cloud-provisioner/1',
        'X-MonitorIA-VM': settings['vmId'], 'X-MonitorIA-Timestamp': str(timestamp),
        'X-MonitorIA-Nonce': nonce, 'X-MonitorIA-Signature': signature,
        **({'x-vercel-protection-bypass': settings['previewBypass']} if settings.get('previewBypass') else {})})
    with OPENER.open(request, timeout=30) as response:
        if response.geturl().split('?')[0] != settings['apiBase'] + path:
            raise ValueError('redirect_rejected')
        data = response.read(MAX_RESPONSE + 1)
    if len(data) > MAX_RESPONSE:
        raise ValueError('response_too_large')
    return json.loads(data)


def load_settings():
    cloudctl.local_root()
    for path in (CONFIG, KEY):
        stat = path.stat()
        if path.is_symlink() or stat.st_uid != 0 or stat.st_mode & 0o077:
            raise ValueError('insecure_provisioner_files')
    config = json.loads(CONFIG.read_text())
    if not isinstance(config, dict) or not {'vmId', 'protectedInstallations'} <= set(config) <= {'vmId', 'apiBase', 'publicHost', 'protectedInstallations', 'ordinaryAuto'}:
        raise ValueError('invalid_config')
    vm_id, api_base = config.get('vmId'), config.get('apiBase', API_BASE)
    preview = isinstance(api_base, str) and bool(PREVIEW_RE.fullmatch(api_base))
    if not isinstance(vm_id, str) or not VM_RE.fullmatch(vm_id) or not (preview or api_base in (API_BASE, 'https://www.monitoria.cam')):
        raise ValueError('invalid_config')
    preview_bypass = None
    if preview:
        stat = PREVIEW_BYPASS.stat()
        if PREVIEW_BYPASS.is_symlink() or stat.st_uid != 0 or stat.st_mode & 0o077:
            raise ValueError('insecure_provisioner_files')
        preview_bypass = PREVIEW_BYPASS.read_text().strip()
        if not re.fullmatch(r'[A-Za-z0-9]{16,64}', preview_bypass):
            raise ValueError('invalid_preview_bypass')
    # Required and non-empty: protection of existing pilots must never fail open.
    protected = config.get('protectedInstallations')
    if not isinstance(protected, list) or not protected or not all(is_uuid(x) for x in protected):
        raise ValueError('invalid_config')
    public_host = cloudctl.public_v4(config.get('publicHost', source_writer.PUBLIC_HOST))
    raw = KEY.read_text().strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{43,}', raw):
        raise ValueError('invalid_key')
    secret = base64.urlsafe_b64decode(raw + '=' * (-len(raw) % 4))
    if len(secret) < 32:
        raise ValueError('invalid_key')
    auto=config.get('ordinaryAuto')
    if auto is not None and (not isinstance(auto,dict) or set(auto)!={'maxCameras','detectorGid'}
        or type(auto['maxCameras']) is not int or not 1<=auto['maxCameras']<=20
        or type(auto['detectorGid']) is not int or auto['detectorGid']<=0):
        raise ValueError('invalid_auto_config')
    return {'ordinaryAuto': auto, 'vmId': vm_id, 'apiBase': api_base, 'secret': secret, 'protected': set(protected), 'publicHost': public_host,
            'previewBypass': preview_bypass}


def run_once(settings, transport=post, executor=execute, ledger=LEDGER):
    claim = transport(settings, '/api/internal/cloud-provisioner/claim', {})
    job = claim.get('job') if isinstance(claim, dict) else None
    if not job:
        return None
    envelope, signature = job.get('envelope'), job.get('signature')
    job_id = envelope.get('jobId') if isinstance(envelope, dict) else None
    try:
        validate_envelope(envelope, signature, settings['secret'], settings['vmId'])
        if ledger_seen(job_id, ledger):
            raise JobError('job_rejected')
        ledger_add(job_id, ledger)
        context = {k: job.get(k) for k in ('installationId', 'pairingCode')}
        expected = delivery_mac(job_id, context['installationId'], context['pairingCode'], settings['secret'])
        if not isinstance(job.get('delivery'), str) or not hmac.compare_digest(expected, job['delivery']):
            raise JobError('job_rejected')
        if envelope['operation'] not in ('provision_rtmp_link', 'provision_rtsp_pull') and context.get('installationId') != envelope['installationId']:
            raise JobError('installation_mismatch')
        completion = {'jobId': job_id, 'ok': True, 'result': executor(envelope, context, settings)}
    except JobError as error:
        completion = {'jobId': job_id, 'ok': False, 'errorCode': error.code}
        if error.result:
            completion['result'] = error.result
    except Exception:  # noqa: BLE001 - never leak exception text, stderr or secrets
        completion = {'jobId': job_id, 'ok': False, 'errorCode': 'internal'}
    finally:
        job.pop('pairingCode', None)
    if not is_uuid(job_id):
        return None  # Unverifiable job: nothing to report against.
    try:
        transport(settings, '/api/internal/cloud-provisioner/complete', completion)
    except Exception:  # noqa: BLE001 - free the serial VM queue with a generic failure
        completion = {'jobId': job_id, 'ok': False, 'errorCode': 'internal'}
        transport(settings, '/api/internal/cloud-provisioner/complete', completion)
    return completion


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--once', action='store_true', help='claim at most one job and exit')
    args = parser.parse_args()
    settings = load_settings()
    LOCK.parent.mkdir(exist_ok=True)
    with open(LOCK, 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError('already_running')
        last_auto=0.
        while True:
            if settings.get('ordinaryAuto') and time.monotonic()-last_auto>=60:
                last_auto=time.monotonic()
                try:
                    from ordinary_reconcile import reconcile
                    reconcile(settings,post,current_inventory())
                except Exception:
                    print('{"ordinaryAuto":"pending"}',flush=True)
            try:
                outcome = run_once(settings)
                if outcome is not None:
                    print(json.dumps({'jobId': outcome['jobId'], 'ok': outcome['ok'], 'errorCode': outcome.get('errorCode')}), flush=True)
            except Exception:  # noqa: BLE001
                print('{"poll":"failed"}', flush=True)
                outcome = None
            if args.once:
                return
            time.sleep(5 if outcome else 20 + secrets.randbelow(10))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError):
        print('Provisioner refused to start; verify host, root-owned 0600 config/key and approved API base.', file=sys.stderr)
        sys.exit(1)


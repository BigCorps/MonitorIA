"""Workers A and B for the isolated durable synthetic issuer. No production client here."""
import base64
import hashlib
import json
import os
import sys
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from uuid import UUID, uuid5

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from video_audit_checkpoint import AuditCheckpoint
from video_audit_client import NoRedirect, _registration
from video_audit_manifest import blind_manifest, operation
from video_audit_review import Review
from video_audit_synthetic_oauth import SyntheticOAuth, CALLBACK
from video_audit_synthetic_service import endpoint, MAX_BODY


class Broker:
    def __init__(self, base, token, key, scope, opener):
        if not token or len(key) != 32:
            raise ValueError("invalid_test_credentials")
        self.base, self.token, self.scope, self.opener = base, token, scope, opener
        self.cipher = AESGCM(key)

    def request(self, name, *, body=None, version=0):
        url = self.base + "/state/" + name
        data = None if body is None else json.dumps({
            "sealed": base64.b64encode(body).decode(), "version": version,
        }).encode()
        req = Request(url, data=data, method="GET" if data is None else "PUT", headers={
            "Authorization": "Bearer " + self.token, "Content-Type": "application/json",
            "X-Synthetic-Organization": self.scope[0], "X-Synthetic-Principal": self.scope[1],
        })
        try:
            with self.opener.open(req, timeout=20) as resp:
                raw = resp.read(MAX_BODY+1)
                if len(raw) > MAX_BODY:
                    raise ValueError("oversized_response")
                return json.loads(raw)
        except HTTPError as error:
            if error.code == 404 and data is None:
                return None
            if error.code == 409:
                raise RuntimeError("synthetic_state_conflict") from None
            raise RuntimeError("synthetic_broker_unavailable") from None
        except Exception:
            raise RuntimeError("synthetic_broker_unavailable") from None

    def _aad(self, name, rev):
        return json.dumps(["monitoria-synthetic-state-v1", self.base, self.scope, name, rev],
                          separators=(",", ":")).encode()

    def load(self, name):
        value = self.request(name)
        if value is None:
            return 0, {}
        rev = value["version"]
        sealed = base64.b64decode(value["sealed"], validate=True)
        data = self.cipher.decrypt(sealed[:12], sealed[12:], self._aad(name, rev))
        return rev, json.loads(data)

    def commit(self, name, revision, value):
        nonce = os.urandom(12)
        sealed = nonce + self.cipher.encrypt(nonce, json.dumps(value).encode(), self._aad(name, revision+1))
        self.request(name, body=sealed, version=revision)

    def put_immutable(self, name, body):
        self.request("object-"+name.replace("/", "-"), body=body)

    def get(self, name, *, max_bytes):
        value = self.request("object-"+name.replace("/", "-"))
        if value is None:
            raise FileNotFoundError("absent_checkpoint")
        data = base64.b64decode(value["sealed"], validate=True)
        if len(data) > max_bytes:
            raise ValueError("checkpoint_object_too_large")
        return data


class RemoteVault:
    # The broker's compare-and-swap commits the refresh intent before network I/O.
    # A second writer fails before redeeming the previous token.
    def __init__(self, broker, resource, client_id, *, first_revision=None):
        self.broker, self.resource, self.client_id = broker, resource, client_id
        self.first_revision = first_revision

    def rotation(self):
        return nullcontext()

    @contextmanager
    def __call__(self):
        rev, value = self.broker.load("vault")
        if self.first_revision is not None:
            if rev != self.first_revision:
                raise RuntimeError("unexpected_vault_revision")
            self.first_revision = None
        before = value.copy()
        yield value
        if value != before:
            if value.get("resource") != self.resource or value.get("client_id") != self.client_id:
                raise PermissionError("invalid_audience")
            self.broker.commit("vault", rev, value)

    def initialize(self, state):
        with self() as current:
            if current:
                raise PermissionError("vault_already_initialized")
            current.update(state)


class RemoteSyntheticOAuth(SyntheticOAuth):
    def __init__(self, base, client_id, client_secret, opener):
        _registration(client_id, client_secret)
        self._resource = base + "/mcp/auditoria"
        self.client_id, self._secret, self._opener = client_id, client_secret, opener

    def authorize_fixture(self, vault):
        auth, finish = self.start_authorization(vault)
        basic = base64.b64encode((self.client_id+":"+self._secret).encode()).decode()
        try:
            with self._opener.open(Request(auth, headers={"Authorization": "Basic "+basic}), timeout=20):
                raise RuntimeError("synthetic_callback_expected")
        except HTTPError as error:
            if error.code != 303:
                raise RuntimeError("synthetic_authorization_failed") from None
            callback = error.headers.get("Location", "")
        if urlsplit(callback)._replace(query="").geturl() != CALLBACK:
            raise PermissionError("invalid_synthetic_callback")
        finish(callback)


def workflow(phase, settings, root, *, local=False):
    if phase not in ("check", "A", "B", "C"):
        raise ValueError("invalid_synthetic_phase")
    run = UUID(settings["run_id"])
    base = endpoint(settings["origin"], str(run), approved_host=settings["approved_host"], local=local)
    if settings["broker_url"] != base:
        raise ValueError("broker_must_match_synthetic_run")
    scope = [str(UUID(settings[k])) for k in ("organization_id", "principal_id", "run_id")]
    opener = build_opener(ProxyHandler({}), NoRedirect) if local else build_opener(NoRedirect)
    key = base64.b64decode(settings["vault_key"], validate=True)
    broker = Broker(base, settings["broker_token"], key, scope, opener)
    oauth = RemoteSyntheticOAuth(base, settings["client_id"], settings["client_secret"], opener)
    vault = RemoteVault(broker, oauth.resource, oauth.client_id)
    if broker.request("status") != dict(synthetic=True, state_ready=True):
        raise RuntimeError("unexpected_synthetic_service")
    if phase == "check":
        return dict(phase=phase, broker_authenticated=True)
    fake = dict(kind="event", organization_id=scope[0], site_id=str(uuid5(run, "site")),
                camera_id=str(uuid5(run, "camera")), file_id=str(uuid5(run, "file")),
                event_id=str(uuid5(run, "event")), bytes=1, sha256=hashlib.sha256(b"a").hexdigest(),
                starts_at="2026-12-16T12:00:00Z", ends_at="2026-12-16T12:00:06Z")
    manifest = blind_manifest([fake], "2026-12-16")
    review = Review(root, str(run), "codex", manifest)
    checkpoint = AuditCheckpoint(review, key, organization=scope[0], principal=scope[1],
                                 require_access=lambda request: request["organization_id"] == scope[0]
                                 and request["principal_id"] == scope[1] and request["audit_id"] == scope[2])
    if phase == "A":
        rev, head = broker.load("head")
        if rev or head:
            raise PermissionError("synthetic_run_already_started")
        vault_rev, state = broker.load("vault")
        if vault_rev == 0:
            oauth.authorize_fixture(vault)
            vault_rev, state = broker.load("vault")
        if vault_rev != 1 or state.get("uncertain") is not False:
            raise PermissionError("unexpected_first_authorization")
        expiry = state["expires_at"]
        review.mark_unavailable(operation(fake), "Fixture sintética sem MP4 de origem.")
        broker.commit("head", rev, {"checkpoint": checkpoint.save(broker), "first_expires_at": expiry})
        return dict(phase="A", checkpoint_saved=True, source_expiry=int(expiry))
    rev, head = broker.load("head")
    if not rev:
        raise PermissionError("missing_checkpoint")
    checkpoint.restore(broker, head["checkpoint"])
    expected = 1 if phase == "B" else 3
    vault_rev, state = broker.load("vault")
    if vault_rev != expected or state.get("uncertain") is not False:
        raise PermissionError("unexpected_vault_revision")
    now = time.time()
    if phase == "B" and now < state["expires_at"]:
        raise PermissionError("start_after_first_access_expires")
    if phase == "C" and now + 75 >= state["expires_at"]:
        raise PermissionError("verification_window_closed")
    probe = RemoteVault(broker, oauth.resource, oauth.client_id, first_revision=expected)
    value = oauth.session(probe)("synthetic_status", {})
    vault_rev, fresh = broker.load("vault")
    rotated = state["refresh_token"] != fresh["refresh_token"]
    if vault_rev != 3 or rotated != (phase == "B"):
        raise RuntimeError("unexpected_synthetic_rotation_count")
    return dict(phase=phase, restored_note=bool(review.report()["casos"][0]["comparacao"]["justificativa"]),
                rotated=rotated, synthetic=value == {"synthetic": True}, media_bytes=0)


def main():
    from argparse import ArgumentParser
    parser = ArgumentParser()
    parser.add_argument("phase", choices=["check", "A", "B", "C"])
    parser.add_argument("workdir", type=Path)
    args = parser.parse_args()
    env = {
        "origin":"MONITORIA_SYNTHETIC_ORIGIN",
        "approved_host":"MONITORIA_SYNTHETIC_APPROVED_HOST",
        "broker_url":"MONITORIA_SYNTHETIC_BROKER_URL",
        "run_id":"MONITORIA_SYNTHETIC_RUN_ID",
        "organization_id":"MONITORIA_SYNTHETIC_ORG_ID",
        "principal_id":"MONITORIA_SYNTHETIC_PRINCIPAL_ID",
        "client_id":"MONITORIA_SYNTHETIC_CLIENT_ID",
        "client_secret":"MONITORIA_SYNTHETIC_CLIENT_SECRET",
        "broker_token":"MONITORIA_SYNTHETIC_BROKER_TOKEN",
        "vault_key":"MONITORIA_SYNTHETIC_VAULT_KEY",
    }
    try:
        values = {k: os.environ[v] for k, v in env.items()}
        print(json.dumps(workflow(args.phase, values, args.workdir)))
    except KeyError as err:
        sys.exit("Vínculo ausente: " + str(err.args[0]) if err.args[0] in env.values() else "Estado sintético incompleto.")
    except Exception:
        # No provider response, token, challenge or URL goes to the console.
        sys.exit("Etapa sintética falhou. Confira o vínculo, o prazo e o estado pelo operador do teste.")


if __name__ == "__main__":
    main()

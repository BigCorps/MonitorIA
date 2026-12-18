import base64
import hashlib
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from video_audit_client import OAUTH_SCOPE, PRODUCTION_RESOURCE, NoRedirect, rotating_session
from video_audit_synthetic_oauth import CALLBACK, SyntheticOAuth
from video_audit_vault import FileVault


class SilentHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_json(self, data, status=200):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())


class Issuer(SilentHandler):
    def do_GET(self):
        issuer = self.server
        request = urlsplit(self.path)
        fields = parse_qs(request.query)
        if request.path != "/mcp/auditoria/authorize" or any(
            fields.get(k) != [v] for k, v in dict(
                client_id=issuer.client_id, scope=OAUTH_SCOPE, resource=issuer.resource,
                redirect_uri=CALLBACK, code_challenge_method="S256", response_type="code",
            ).items()
        ):
            return self.send_json({}, 400)
        issuer.code = secrets.token_urlsafe(32)
        issuer.challenge = fields["code_challenge"][0]
        self.send_response(303)
        self.send_header("Location", CALLBACK+"?"+urlencode({
            "code": issuer.code, "state": fields["state"][0], "iss": issuer.resource,
        }))
        self.end_headers()

    def do_POST(self):
        issuer = self.server
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        if self.path.endswith("/token"):
            params = parse_qs(body.decode())
            if any(params.get(k) != [v] for k, v in dict(
                client_id=issuer.client_id, client_secret=issuer.client_secret,
                resource=issuer.resource,
            ).items()):
                return self.send_json({}, 400)
            if params.get("grant_type") == ["authorization_code"]:
                proof = params.get("code_verifier", [""])[0]
                challenge = base64.urlsafe_b64encode(hashlib.sha256(proof.encode()).digest()).decode().rstrip("=")
                if (issuer.code is None or params.get("code") != [issuer.code]
                        or params.get("redirect_uri") != [CALLBACK] or challenge != issuer.challenge):
                    return self.send_json({}, 400)
                issuer.code = None
                issuer.exchanges += 1
                ttl = 2
            elif params.get("grant_type") == ["refresh_token"]:
                if issuer.refresh is None or params.get("refresh_token") != [issuer.refresh]:
                    issuer.access = None
                    return self.send_json({"error": "invalid_grant"}, 400)
                issuer.refreshes += 1
                ttl = 300
            else:
                return self.send_json({}, 400)
            issuer.access, issuer.refresh = ("va_"+secrets.token_urlsafe(32), "vr_"+secrets.token_urlsafe(32))
            issuer.expires = time.time()+ttl
            return self.send_json(dict(
                token_type="Bearer", scope=OAUTH_SCOPE, expires_in=ttl,
                access_token=issuer.access, refresh_token=issuer.refresh,
            ))
        if (self.path != "/mcp/auditoria" or issuer.access is None or time.time() >= issuer.expires
                or self.headers.get("Authorization") != "Bearer "+issuer.access
                or self.headers.get("X-MonitorIA-Delivery")):
            return self.send_json({}, 401)
        message = json.loads(body)
        method = message["method"]
        if method == "notifications/initialized":
            self.send_response(202)
            return self.end_headers()
        if method == "initialize":
            result = {"protocolVersion": "2025-06-18", "serverInfo": {"name": "MonitorIA-auditoria"}}
        elif method == "tools/call" and message["params"]["name"] == "synthetic_status":
            result = {"content": [{"type": "text", "text": '{"synthetic":true}'}]}
        else:
            return self.send_json({}, 400)
        return self.send_json({"id": message["id"], "jsonrpc": "2.0", "result": result})


class FixedCallback(SilentHandler):
    def do_GET(self):
        self.server.callback = CALLBACK.removesuffix("/callback") + self.path
        self.send_json({"received": True})


def worker(mode):
    # Test-only input. The two processes obtain the same key without a command-line argument.
    config = json.load(sys.stdin)
    oauth = SyntheticOAuth(config["port"], config["client_id"], config["secret"])
    vault = FileVault(config["root"], bytes.fromhex(config["key"]), resource=oauth.resource,
                      client_id=config["client_id"], organization=config["org"], principal=config["principal"])
    if mode == "first":
        auth_url, finish = oauth.start_authorization(vault)
        with HTTPServer(("127.0.0.1", 47531), FixedCallback) as receiver:
            thread = threading.Thread(target=receiver.serve_forever, daemon=True)
            thread.start()
            try:
                # An HTTP client stands in for a browser running beside the listener.
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
                with unittest.TestCase().assertRaises(HTTPError) as redirect:
                    opener.open(auth_url, timeout=5)
                with redirect.exception as response:
                    location = response.headers["Location"]
                    assert response.code == 303
                    assert urlsplit(location)._replace(query="").geturl() == CALLBACK
                with opener.open(location, timeout=5) as result:
                    assert result.status == 200
                assert receiver.callback
                first = receiver.callback
                with unittest.TestCase().assertRaises(PermissionError):
                    finish(first.replace("state=", "unexpected="))
                finish(first)
            finally:
                receiver.shutdown()
                thread.join()
    else:
        with vault() as state:
            expiry = state["expires_at"]
            old = state["refresh_token"]
        if mode == "second":
            time.sleep(max(0, expiry-time.time()+0.1))
            assert time.time() >= expiry
        status = oauth.session(vault)("synthetic_status", {})
        assert status == {"synthetic": True}
        with vault() as state:
            assert not state["uncertain"]
            if mode == "second":
                assert state["refresh_token"] != old
            else:
                assert state["refresh_token"] == old
    print(mode+" ok")


class PersistentOAuthTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.org, self.principal = str(uuid4()), str(uuid4())
        self.key = os.urandom(32)
        self.client_id = "audit-codex-synthetic-test"

    def vault(self, resource=PRODUCTION_RESOURCE, org=None, key=None):
        return FileVault(self.root, self.key if key is None else key, resource=resource,
                         client_id=self.client_id, organization=org or self.org, principal=self.principal)

    def test_rotation_across_independent_processes(self):
        with HTTPServer(("127.0.0.1", 0), Issuer) as issuer:
            issuer.resource = f"http://127.0.0.1:{issuer.server_port}/mcp/auditoria"
            issuer.client_id, issuer.client_secret = self.client_id, secrets.token_urlsafe(32)
            issuer.exchanges, issuer.refreshes = 0, 0
            thread = threading.Thread(target=issuer.serve_forever, daemon=True)
            thread.start()
            try:
                config = dict(port=issuer.server_port, client_id=issuer.client_id, secret=issuer.client_secret,
                              root=str(self.root), org=self.org, principal=self.principal, key=self.key.hex())
                env = dict(os.environ, HTTP_PROXY="http://127.0.0.1:1", http_proxy="http://127.0.0.1:1",
                           NO_PROXY="", no_proxy="")
                for mode in ("first", "second", "third"):
                    result = subprocess.run([sys.executable, __file__, mode], input=json.dumps(config),
                                            capture_output=True, text=True, timeout=15, env=env)
                    self.assertEqual(result.returncode, 0, "synthetic OAuth worker failed")
                    self.assertEqual(result.stdout.strip(), mode+" ok")
                    self.assertEqual(issuer.exchanges, 1)
                    self.assertEqual(issuer.refreshes, int(mode != "first"))
                    self.assertNotIn(issuer.refresh.encode(), self.vault(issuer.resource).file.read_bytes())
            finally:
                issuer.shutdown()
                thread.join()

    def seed(self, vault):
        state = dict(resource=vault.resource, client_id=self.client_id,
                     access_token="va_"+"a"*43, refresh_token="vr_"+"r"*43,
                     expires_at=0, uncertain=False)
        vault.initialize(state)
        return state

    def test_wrong_key_scope_and_interrupted_refresh(self):
        vault = self.vault()
        state = self.seed(vault)
        self.assertEqual(vault.file.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(state["access_token"].encode(), vault.file.read_bytes())
        self.assertNotIn(state["refresh_token"].encode(), vault.file.read_bytes())
        wrong_scope = self.vault(org=str(uuid4()))
        wrong_scope.file.write_bytes(vault.file.read_bytes())
        wrong_scope.file.chmod(0o600)
        for candidate in (wrong_scope, self.vault(key=os.urandom(32))):
            with self.assertRaises(PermissionError), candidate():
                pass
        # Emulate process death after its intent was committed and before storing the response.
        with vault() as pending:
            pending["uncertain"] = True
        with patch("video_audit_client.urllib.request.build_opener") as opener:
            with self.assertRaisesRegex(PermissionError, "reauthorization_required"):
                rotating_session(self.client_id, "s"*32, self.vault())("transfer_summary", {})
            opener.assert_not_called()

    def test_synthetic_state_cannot_be_sent_to_production(self):
        oauth = SyntheticOAuth(45679, self.client_id, "s"*32)
        synthetic_vault = self.vault(oauth.resource)
        self.seed(synthetic_vault)
        with patch("video_audit_client.urllib.request.build_opener") as opener:
            with self.assertRaisesRegex(PermissionError, "invalid_audience"):
                rotating_session(self.client_id, "s"*32, synthetic_vault)("transfer_summary", {})
            opener.assert_not_called()
        with self.assertRaises(ValueError):
            SyntheticOAuth("https://monitoria.cam", self.client_id, "s"*32)


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] in ("first", "second", "third"):
        worker(sys.argv[1])
    else:
        unittest.main()

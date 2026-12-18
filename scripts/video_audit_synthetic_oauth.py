"""OAuth worker for an explicit local synthetic issuer. Never sends traffic to production."""
import base64
import hashlib
import hmac
import re
import secrets
import time
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import ProxyHandler, build_opener

from video_audit_client import (
    NoRedirect, OAUTH_SCOPE, _exchange, _mcp_session, _registration, _rotating_session,
)

CALLBACK = "http://127.0.0.1:47531/callback"


class SyntheticOAuth:
    def __init__(self, port, client_id, client_secret):
        _registration(client_id, client_secret)
        if type(port) is not int or not 1024 <= port <= 65535 or port == 47531:
            raise ValueError("invalid_synthetic_port")
        self._resource = f"http://127.0.0.1:{port}/mcp/auditoria"
        self.client_id = client_id
        self._secret = client_secret
        # Honor the loopback-only boundary even with an environment proxy configured.
        self._opener = build_opener(ProxyHandler({}), NoRedirect)

    @property
    def resource(self):
        return self._resource

    def start_authorization(self, vault):
        """Return a private auth URL and a one-use callback consumer."""
        if vault.resource != self.resource or vault.client_id != self.client_id:
            raise PermissionError("invalid_audience")
        with vault() as existing:
            if existing:
                raise PermissionError("vault_already_initialized")
        state = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        url = self.resource+"/authorize?"+urlencode({
            "client_id": self.client_id, "response_type": "code", "redirect_uri": CALLBACK,
            "scope": OAUTH_SCOPE, "resource": self.resource, "state": state,
            "code_challenge": challenge, "code_challenge_method": "S256",
        })
        used = False

        def finish(callback_url):
            nonlocal used
            if used:
                raise PermissionError("authorization_already_consumed")
            callback = urlsplit(callback_url)
            fields = parse_qs(callback.query, keep_blank_values=True)
            state_received = fields.get("state", [])
            codes = fields.get("code", [])
            if (callback._replace(query="").geturl() != CALLBACK or "error" in fields
                    or fields.get("iss") != [self.resource] or len(state_received) != 1
                    or not hmac.compare_digest(state_received[0].encode(), state.encode())
                    or len(codes) != 1 or not re.fullmatch(r"[A-Za-z0-9_-]{43}", codes[0])):
                raise PermissionError("invalid_synthetic_callback")
            used = True
            with vault.rotation():
                with vault() as existing:
                    if existing:
                        raise PermissionError("vault_already_initialized")
                started = time.time()
                fresh = self.exchange(self.client_id, self._secret, grant_type="authorization_code",
                                      code=codes[0], code_verifier=verifier, redirect_uri=CALLBACK)
                vault.initialize(dict(resource=self.resource, client_id=self.client_id,
                                      access_token=fresh["access_token"], refresh_token=fresh["refresh_token"],
                                      expires_at=started+fresh["expires_in"], uncertain=False))

        return url, finish

    def exchange(self, client_id, client_secret, **grant):
        return _exchange(self.resource, self._opener, client_id, client_secret, **grant)

    def session(self, vault, *, clock=None):
        def connect(bearer):
            return _mcp_session(bearer, self.resource, self._opener, {"synthetic_status"})

        return _rotating_session(self.client_id, self._secret, vault, resource=self.resource,
                                 exchange=self.exchange, connect=connect, clock=clock or time.time)

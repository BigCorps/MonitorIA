"""Standalone synthetic OAuth issuer and ciphertext broker for one test run."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

from video_audit_client import OAUTH_SCOPE, _registration

CALLBACK = "http://127.0.0.1:47531/callback"
MAX_BODY = 12 * 1024 * 1024
MAX_DB_BYTES = 32 * 1024 * 1024
LAB_HOST = "audit-synthetic.monitoria.cam"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def match(value, expected):
    return hmac.compare_digest(value.encode(), expected.encode())


def endpoint(origin, run_id, *, approved_host, local=False):
    u = urlsplit(origin)
    host = u.hostname or ""
    production_dns = host == "monitoria.cam" or host.endswith(".monitoria.cam")
    invalid = (host != approved_host or origin != f"{u.scheme}://{u.netloc}" or u.username or u.password
               or (production_dns and host != LAB_HOST))
    https_host = (u.scheme == "https" and u.netloc == host
                  and re.fullmatch(r"[a-z0-9][a-z0-9.-]*[a-z0-9]", host) and "." in host
                  and ".." not in host)
    loopback = local and u.scheme == "http" and host == "127.0.0.1" and u.port is not None
    allowed = https_host or loopback
    if invalid or not allowed:
        raise ValueError("isolated_origin_required")
    return origin + f"/audit-synthetic/{UUID(run_id)}"


class SyntheticState:
    def __init__(self, path, base, client_id, client_secret, broker_token, *, organization_id, principal_id, expires, first_access_ttl=10, access_ttl=180):
        _registration(client_id, client_secret)
        if len(broker_token) < 32 or match(broker_token, client_secret):
            raise ValueError("separate_broker_credential_required")
        if (type(access_ttl) is not int or type(first_access_ttl) is not int
                or not 2 <= first_access_ttl <= access_ttl <= 3600 or not time.time() < expires <= time.time()+86400):
            raise ValueError("invalid_synthetic_window")
        folder = Path(path).absolute()
        if folder.resolve() != folder or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o077:
            raise PermissionError("private_state_directory_required")
        self.path = folder / "synthetic.sqlite"
        if self.path.is_symlink() or (self.path.exists() and
                (not self.path.is_file() or self.path.stat().st_mode & 0o077 or self.path.stat().st_uid != os.getuid())):
            raise PermissionError("unsafe_state_file")
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        self.base, self.resource = base, base+"/mcp/auditoria"
        self.prefix = urlsplit(base).path
        self.client_id, self.expires, self.access_ttl = client_id, expires, access_ttl
        self.first_access_ttl = first_access_ttl
        self.organization_id, self.principal_id = str(UUID(organization_id)), str(UUID(principal_id))
        self.secret_hash, self.broker_hash = digest(client_secret), digest(broker_token)
        with self.db() as con:
            con.executescript("""
                CREATE TABLE IF NOT EXISTS settings (fingerprint TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS codes (digest TEXT PRIMARY KEY, challenge TEXT NOT NULL, expiry REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS grants (family TEXT PRIMARY KEY, access TEXT NOT NULL, refresh TEXT NOT NULL,
                                                    expiry REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS used_refresh (digest TEXT PRIMARY KEY, family TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, version INTEGER NOT NULL, body BLOB NOT NULL);
            """)
            # executescript closes the previous transaction. Bind the run in a new one.
            con.execute("BEGIN IMMEDIATE")
            fingerprint = digest(json.dumps([
                base, client_id, self.secret_hash, self.broker_hash, self.organization_id, self.principal_id,
                expires, first_access_ttl, access_ttl,
            ]))
            old = con.execute("SELECT fingerprint FROM settings").fetchone()
            if old is None:
                con.execute("INSERT INTO settings VALUES (?)", (fingerprint,))
            elif old[0] != fingerprint:
                raise PermissionError("synthetic_run_binding_changed")

    @contextmanager
    def db(self):
        con = sqlite3.connect(self.path, timeout=5, isolation_level="IMMEDIATE")
        try:
            page_size, = con.execute("PRAGMA page_size").fetchone()
            limit = MAX_DB_BYTES // page_size
            current, = con.execute(f"PRAGMA max_page_count={limit}").fetchone()
            if current > limit:
                raise sqlite3.OperationalError("synthetic storage limit exceeded")
            con.execute("BEGIN IMMEDIATE")
            yield con
            con.commit()
        finally:
            con.close()

    def issue(self, params):
        if (params.get("client_id") != self.client_id or
                not match(digest(params.get("client_secret", "")), self.secret_hash) or
                params.get("resource") != self.resource or params.get("scope", OAUTH_SCOPE) != OAUTH_SCOPE):
            return None
        with self.db() as con:
            now = time.time()
            if now >= self.expires:
                return None
            if params.get("grant_type") == "authorization_code":
                verifier = params.get("code_verifier", "")
                if (params.get("redirect_uri") != CALLBACK or
                        not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier)):
                    return None
                code_hash = digest(params.get("code", ""))
                row = con.execute("SELECT challenge,expiry FROM codes WHERE digest=?", (code_hash,)).fetchone()
                proof = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
                if not row or row[1] <= now or not match(row[0], proof):
                    return None
                con.execute("DELETE FROM codes WHERE digest=?", (code_hash,))
                family = secrets.token_hex(16)
                lifetime = self.first_access_ttl
            elif params.get("grant_type") == "refresh_token":
                old = digest(params.get("refresh_token", ""))
                used = con.execute("SELECT family FROM used_refresh WHERE digest=?", (old,)).fetchone()
                if used:
                    con.execute("DELETE FROM grants WHERE family=?", used)
                    return None
                row = con.execute("SELECT family FROM grants WHERE refresh=?", (old,)).fetchone()
                if not row:
                    return None
                family = row[0]
                con.execute("INSERT INTO used_refresh VALUES (?,?)", (old, family))
                lifetime = self.access_ttl
            else:
                return None
            access, refresh = "va_"+secrets.token_urlsafe(32), "vr_"+secrets.token_urlsafe(32)
            expiry = min(self.expires, now+lifetime)
            ttl = int(expiry-now)
            if ttl <= 0:
                return None
            con.execute("INSERT OR REPLACE INTO grants VALUES (?,?,?,?)",
                        (family, digest(access), digest(refresh), expiry))
            return dict(access_token=access, refresh_token=refresh, expires_in=ttl,
                        token_type="Bearer", scope=OAUTH_SCOPE)


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        pass

    def reply(self, status, body=None, **headers):
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def basic_client(self):
        try:
            kind, encoded = self.headers.get("Authorization", "").split(" ", 1)
            name, secret = base64.b64decode(encoded, validate=True).decode().split(":", 1)
            return kind == "Basic" and name == self.state.client_id and match(digest(secret), self.state.secret_hash)
        except (ValueError, UnicodeError):
            return False

    def bearer(self):
        value = self.headers.get("Authorization", "")
        return value.removeprefix("Bearer ") if value.startswith("Bearer ") else ""

    def fields(self, data):
        fields = parse_qs(data, keep_blank_values=True, max_num_fields=16, strict_parsing=True)
        if any(len(v) != 1 for v in fields.values()):
            raise ValueError("duplicate_field")
        return {k: v[0] for k, v in fields.items()}

    def request_body(self):
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 <= size <= MAX_BODY:
            raise ValueError("invalid_size")
        return self.rfile.read(size)

    def dispatch(self):
        self.state = self.server.state
        if time.time() >= self.state.expires:
            return self.reply(410)
        u = urlsplit(self.path)
        if not u.path.startswith(self.state.prefix + "/"):
            return self.reply(404)
        route = u.path.removeprefix(self.state.prefix)
        if self.command == "GET" and route == "/mcp/auditoria/authorize":
            if not self.basic_client():
                return self.reply(401)
            p = self.fields(u.query)
            required = dict(client_id=self.state.client_id, resource=self.state.resource,
                            redirect_uri=CALLBACK, response_type="code", code_challenge_method="S256", scope=OAUTH_SCOPE)
            if (any(p.get(k) != v for k, v in required.items())
                    or not re.fullmatch(r"[A-Za-z0-9_-]{43}", p.get("state", ""))
                    or not re.fullmatch(r"[A-Za-z0-9_-]{43}", p.get("code_challenge", ""))):
                return self.reply(400)
            code = secrets.token_urlsafe(32)
            with self.state.db() as con:
                now = time.time()
                if now >= self.state.expires:
                    return self.reply(410)
                con.execute("DELETE FROM codes WHERE expiry <= ?", (now,))
                con.execute("INSERT INTO codes VALUES (?,?,?)",
                            (digest(code), p["code_challenge"], min(now+90, self.state.expires)))
            redirect = CALLBACK+"?"+urlencode(dict(code=code, state=p["state"], iss=self.state.resource))
            return self.reply(303, Location=redirect)
        if u.query or u.fragment:
            return self.reply(400)
        if self.command == "POST" and route == "/mcp/auditoria/token":
            tokens = self.state.issue(self.fields(self.request_body().decode()))
            return self.reply(200, tokens) if tokens else self.reply(400, {"error": "invalid_grant"})
        if self.command == "POST" and route == "/mcp/auditoria":
            return self.mcp()
        if route.startswith("/state/"):
            return self.broker(route.removeprefix("/state/"))
        return self.reply(404)

    def mcp(self):
        with self.state.db() as con:
            match_row = con.execute("SELECT expiry FROM grants WHERE access=?", (digest(self.bearer()),)).fetchone()
        if not match_row or match_row[0] <= time.time():
            return self.reply(401)
        p = json.loads(self.request_body())
        if p.get("method") == "initialize":
            value = dict(protocolVersion="2025-06-18", serverInfo=dict(name="MonitorIA-auditoria"))
        elif p.get("method") == "notifications/initialized":
            return self.reply(202)
        elif p.get("method") == "tools/call" and p.get("params") == dict(name="synthetic_status", arguments={}):
            value = dict(content=[dict(type="text", text='{"synthetic":true}')])
        else:
            return self.reply(404)
        return self.reply(200, dict(jsonrpc="2.0", id=p.get("id"), result=value))

    def broker(self, name):
        if not match(digest(self.bearer()), self.state.broker_hash):
            return self.reply(401)
        if (self.headers.get("X-Synthetic-Organization") != self.state.organization_id or
                self.headers.get("X-Synthetic-Principal") != self.state.principal_id):
            return self.reply(403)
        if name == "status" and self.command == "GET":
            return self.reply(200, dict(synthetic=True, state_ready=True))
        object_key = bool(re.fullmatch(r"object-[0-9a-f]{64}-[0-9a-f]{64}", name))
        if not object_key and name not in ("vault", "head"):
            return self.reply(404)
        if self.command == "GET":
            with self.state.db() as con:
                row = con.execute("SELECT version,body FROM state WHERE name=?", (name,)).fetchone()
            if row is None:
                return self.reply(404)
            return self.reply(200, dict(version=row[0], sealed=base64.b64encode(row[1]).decode()))
        if self.command != "PUT":
            return self.reply(405)
        request = json.loads(self.request_body())
        version = request.get("version")
        body = base64.b64decode(request["sealed"], validate=True)
        if type(version) is not int or version < 0 or not 28 <= len(body) <= MAX_BODY*3//4:
            return self.reply(400)
        if (object_key and (version != 0 or hashlib.sha256(body).hexdigest() != name.rsplit("-", 1)[1])):
            return self.reply(400)
        with self.state.db() as con:
            if time.time() >= self.state.expires:
                return self.reply(410)
            row = con.execute("SELECT version FROM state WHERE name=?", (name,)).fetchone()
            if version != (row[0] if row else 0):
                return self.reply(409)
            con.execute("INSERT OR REPLACE INTO state VALUES (?,?,?)", (name, version+1, body))
        return self.reply(200, dict(version=version+1))

    def handle_synthetic(self):
        try:
            self.dispatch()
        except (ValueError, KeyError, TypeError, AttributeError):
            self.reply(400)
        except (sqlite3.Error, OSError):
            self.reply(503)

    do_GET = handle_synthetic
    do_POST = handle_synthetic
    do_PUT = handle_synthetic


def main():
    import sys
    # stdin carries configuration from the host's private service settings.
    # Only the existing TLS reverse proxy should reach the local listener.
    values = json.load(sys.stdin)
    base = endpoint(values.pop("origin"), values.pop("run_id"), approved_host=values.pop("approved_host"))
    port = values.pop("port")
    if type(port) is not int or not 1024 <= port <= 65535 or port == 47531:
        raise ValueError("invalid_listener_port")
    state = SyntheticState(base=base, **values)
    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        server.state = state
        server.serve_forever()


if __name__ == "__main__":
    main()

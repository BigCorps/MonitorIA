"""Private Linux agent helper. Inject the agent's OAuth MCP call; never a backend key."""
import base64
import fcntl
import hashlib
import json
import os
import re
import tempfile
import urllib.request
from contextlib import nullcontext
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit, parse_qs, urlencode
from uuid import UUID
from zoneinfo import ZoneInfo

PRODUCTION_RESOURCE = "https://monitoria.cam/mcp/auditoria"
OAUTH_SCOPE = "video_audit.read"
STORAGE = "xwejfayeackbrilipgrj.supabase.co"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def direct_get(url, offset=0):
    # No MCP bearer, cookies or admin credentials on the signed GET.
    request = urllib.request.Request(url, headers={"Accept-Encoding": "identity"})
    if offset:
        request.add_header("Range", f"bytes={offset}-")
    return urllib.request.build_opener(NoRedirect).open(request, timeout=90)


def inventory(call, camera, kind, day=None):
    """Pass the same pinned date to both agents. Return references only."""
    zone = ZoneInfo("America/Sao_Paulo")
    day = day or datetime.now(zone).date() - timedelta(days=1)
    if isinstance(day, str):
        day = date.fromisoformat(day)
    start = datetime.combine(day, datetime.min.time(), tzinfo=zone)
    args = dict(camera, kind=kind, action="list", limit=100,
                to=(start+timedelta(days=1)).isoformat())
    args["from"] = start.isoformat()
    while True:
        page = call("get_evidence", args.copy())
        yield from page["files"]
        cursor = page["next_after"]
        if cursor is None:
            return
        if "after" in args and UUID(cursor) <= UUID(args["after"]):
            raise ValueError("invalid_cursor")
        args["after"] = str(UUID(cursor))


def file_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def verify_url(url, camera, kind, item):
    target = urlsplit(url)
    prefix = "/storage/v1/object/sign/"
    folder = camera["organization_id"]+"/"+camera["camera_id"]+"/"
    if (target.scheme != "https" or target.netloc != STORAGE or target.fragment
            or not parse_qs(target.query).get("token")):
        raise ValueError("unexpected_storage")
    if kind == "event":
        path = prefix+"event-clips/"+folder
        expected = re.escape(path)+r"\d{4}/\d{2}/\d{2}/"+re.escape(str(UUID(item["event_id"])))+r"/clip\.mp4"
        if not re.fullmatch(expected, target.path):
            raise ValueError("unexpected_path")
    elif kind != "sale" or target.path != prefix+"pdv-sale-clips/"+folder+str(UUID(item["file_id"]))+".mp4":
        raise ValueError("unexpected_path")


def _sync(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def durable_json(path, obj):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        json.dump(obj, f, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)
    _sync(path.parent)


def _finish(call, pending, partial, target, digest, size, measured=None):
    """Replayable from either side of rename, including after a lost ACK."""
    record = json.loads(pending.read_text())
    if record.get("state") == "receiving":
        offset = record["offset"]
        length = partial.stat().st_size if partial.exists() else 0
        complete = length == size and file_digest(partial) == digest
        # After a hard stop report only bytes proven by the surviving prefix.
        count = length-offset if measured is None and length > offset else measured
        if count is not None and not 0 <= count <= size-offset:
            count = None
        record = dict(audit_id=record["audit_id"], transfer_id=record["transfer_id"],
                      outcome="verified" if complete else "failed", bytes=count)
        if complete:
            with partial.open("rb") as f:
                os.fsync(f.fileno())
            record["sha256"] = digest
        durable_json(pending, record)
    if record["outcome"] == "verified":
        if partial.exists():
            if partial.stat().st_size != size or file_digest(partial) != digest:
                raise RuntimeError("damaged_commit")
            os.replace(partial, target)
            _sync(target.parent)
        # A durable verified receipt describes the historical GET. If the
        # local copy was lost later, replay it idempotently but never reuse
        # the damaged file. obtain rechecks the current SHA before any reuse.
        if target.exists() and (target.stat().st_size != size or file_digest(target) != digest):
            target.unlink()
            _sync(target.parent)
    elif partial.exists() and partial.stat().st_size >= size:
        partial.unlink()
        _sync(partial.parent)
    if call("record_transfer", record).get("accepted") is not True:
        raise RuntimeError("ack_pending")
    pending.unlink()
    _sync(pending.parent)
    return record


def unseal(signed, private_key):
    """Decrypt only in the private worker. Never return this URL to a chat tool."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric.padding import OAEP, MGF1
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    def decode(value):
        return base64.urlsafe_b64decode(value + "="*(-len(value)%4))
    try:
        header, wrapped, iv, data, tag = signed["delivery"].split(".")
        if json.loads(decode(header)) != {"alg":"RSA-OAEP-256", "enc":"A256GCM"}:
            raise ValueError()
        key = private_key.decrypt(decode(wrapped), OAEP(MGF1(hashes.SHA256()), hashes.SHA256(), None))
        if len(key) != 32 or len(decode(iv)) != 12 or len(decode(tag)) != 16:
            raise ValueError()
        payload = json.loads(AESGCM(key).decrypt(decode(iv), decode(data)+decode(tag), header.encode()))
        if any(payload[k] != signed[k] for k in ("transfer_id", "audit_id", "file_id")):
            raise ValueError()
        return payload["url"]
    except Exception:
        raise PermissionError("delivery_failed") from None


def obtain(call, root, agent, audit_id, camera, kind, item, download=direct_get, *, delivery_key=None, restart_partial=False):
    """One access per SHA within the same agent, run and camera. No URL on disk."""
    if agent not in ("codex", "claude") or kind not in ("event", "sale"):
        raise ValueError("invalid_context")
    digest, size = item["sha256"], item["bytes"]
    if not re.fullmatch("[0-9a-f]{64}", digest) or not isinstance(size, int) or size <= 0:
        raise ValueError("invalid_manifest")
    args = {k: str(UUID(camera[k])) for k in ("organization_id", "site_id", "camera_id")}
    folder = Path(root)
    if folder.is_symlink() or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o077:
        raise PermissionError("private_directory_required")
    for component in (agent, str(UUID(audit_id)), *args.values()):
        folder = folder / component
        folder.mkdir(mode=0o700, exist_ok=True)
        if folder.is_symlink() or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o077:
            raise PermissionError("unsafe_cache")
    args.update(kind=kind, file_id=str(UUID(item["file_id"])), audit_id=str(UUID(audit_id)))
    target, pending, partial = (folder / (digest+suffix) for suffix in (".mp4", ".receipt", ".part"))
    with os.fdopen(os.open(folder/(digest+".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if any(p.is_symlink() for p in (pending, target, partial)):
            raise PermissionError("unsafe_cache")
        if pending.exists():
            _finish(call, pending, partial, target, digest, size)
        if target.exists() and target.stat().st_size == size and file_digest(target) == digest:
            cached = call("get_evidence", dict(args, action="reuse", cached_sha256=digest, reconcile=True))["files"][0]
            if cached.get("reused") is not True or cached["sha256"] != digest or cached["file_id"] != args["file_id"]:
                raise PermissionError("invalid_cache_grant")
            return target, 0
        if restart_partial and partial.exists():
            partial.unlink()
            _sync(folder)
        offset = partial.stat().st_size if partial.exists() else 0
        if offset >= size:
            raise RuntimeError("unexpected_partial")
        if delivery_key is None and download is direct_get:
            raise PermissionError("delivery_key_required")
        signed = call("get_evidence", dict(args, action="sign", resume_from=offset))["files"][0]
        if (signed["file_id"] != args["file_id"] or signed["audit_id"] != args["audit_id"]
                or signed["sha256"] != digest or signed["bytes"] != size):
            raise ValueError("manifest_changed")
        durable_json(pending, dict(audit_id=args["audit_id"], transfer_id=str(UUID(signed["transfer_id"])),
                                   state="receiving", offset=offset))
        count = None
        failure = "download_failed"
        try:
            url = unseal(signed, delivery_key)
            verify_url(url, args, kind, item)
            with (download(url, offset) if offset else download(url)) as response:
                if (response.headers.get_content_type() != "video/mp4"
                        or response.headers.get("Content-Encoding", "identity") != "identity"):
                    raise ValueError("invalid_response")
                if offset:
                    if (response.status != 206 or
                            response.headers.get("Content-Range") != f"bytes {offset}-{size-1}/{size}"):
                        failure = "range_unsupported"
                        raise ValueError(failure)
                elif response.status != 200:
                    raise ValueError("invalid_status")
                count = 0
                with os.fdopen(os.open(partial, os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_NOFOLLOW,
                                      0o600), "ab", buffering=0) as f:
                    _sync(folder)
                    while block := response.read(1024*1024):
                        count += len(block)
                        if offset+count > size or f.write(block) != len(block):
                            raise ValueError("size_mismatch")
                    os.fsync(f.fileno())
        except Exception:
            # Never log a URL from a transport exception.
            pass
        receipt = _finish(call, pending, partial, target, digest, size, count)
        if receipt["outcome"] != "verified":
            raise RuntimeError(failure)
        return target, receipt["bytes"]



def mcp_session(bearer):
    """Optional adapter for a vault-injected *private* OAuth token, never an admin key."""
    return _mcp_session(bearer, PRODUCTION_RESOURCE, urllib.request.build_opener(NoRedirect),
                        {"get_evidence", "record_transfer", "transfer_summary"}, direct_storage=True)


def _mcp_session(bearer, endpoint, opener, allowed_tools, *, direct_storage=False):
    if not re.fullmatch(r"va_[A-Za-z0-9_-]{43}", bearer):
        raise ValueError("private_oauth_required")
    version = "2025-06-18"

    def send(method, params, notice=False):
        payload = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notice:
            payload["id"] = os.urandom(16).hex()
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "MCP-Protocol-Version": version, "Authorization": "Bearer "+bearer}
        if direct_storage:
            headers["X-MonitorIA-Delivery"] = "direct-storage-v1"
        req = urllib.request.Request(endpoint, data=json.dumps(payload).encode(), headers=headers)
        try:
            with opener.open(req, timeout=60) as result:
                if notice and result.status in (200, 202, 204):
                    return
                if result.headers.get_content_type() == "application/json":
                    body = json.load(result)
                else:
                    body = next(obj for line in result if line.startswith(b"data:")
                                for obj in [json.loads(line[5:])] if obj.get("id") == payload["id"])
                if body.get("id") != payload["id"] or "error" in body:
                    raise ValueError("rpc")
                return body["result"]
        except Exception:
            raise RuntimeError("private_mcp_unavailable") from None

    hello = send("initialize", {"protocolVersion": version, "capabilities": {},
                                "clientInfo": {"name": "internal-video-audit", "version": "1.0"}})
    if hello.get("serverInfo", {}).get("name") != "MonitorIA-auditoria" or hello.get("protocolVersion") != version:
        raise ValueError("unexpected_server")
    send("notifications/initialized", {}, notice=True)

    def call(tool, args):
        if tool not in allowed_tools:
            raise ValueError("unknown_tool")
        reply = send("tools/call", {"name": tool, "arguments": args})
        if reply.get("isError"):
            raise PermissionError("tool_rejected")
        return json.loads(reply["content"][0]["text"])
    return call


def record_visual(call, camera, kind, audit_id, item, path, observation, checkpoints_ms, *, root, agent):
    """Commit a real independent reading before requesting a receipt. Never auto-fill."""
    digest = item["sha256"]
    expected = Path(root) / agent / str(UUID(audit_id))
    for k in ("organization_id","site_id","camera_id"):
        expected /= str(UUID(camera[k]))
    if (agent not in ("codex","claude") or kind not in ("event","sale")
            or path.parent != expected or expected.absolute() != expected.resolve()
            or path.name != digest+".mp4" or path.is_symlink() or file_digest(path) != digest or
            path.stat().st_size != item["bytes"] or not 24 <= len(observation.strip()) <= 8000
            or not checkpoints_ms or any(type(t) is not int or t < 0 for t in checkpoints_ms)
            or sorted(set(checkpoints_ms)) != checkpoints_ms):
        raise ValueError("invalid_visual")
    file_id = str(UUID(item["file_id"]))
    visual = dict(sha256=digest, observation=observation.strip(), checkpoints_ms=checkpoints_ms)
    note = path.with_name(kind+"-"+file_id+".visual.json")
    with path.with_suffix(".lock").open("r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if note.is_symlink() or (note.exists() and json.loads(note.read_text()) != visual):
            raise ValueError("immutable_original")
        if not note.exists():
            durable_json(note, visual)
        args = dict(camera, action="visual", kind=kind, audit_id=audit_id, file_id=file_id, visual=visual)
        result = call("get_evidence", args)["files"][0]
        if result["file_id"] != file_id or result.get("visual_recorded") is not True:
            raise RuntimeError("visual_pending")
        return note


def _exchange(resource, opener, client_id, client_secret, **grant):
    data = urlencode(dict(client_id=client_id, client_secret=client_secret,
                          resource=resource, **grant)).encode()
    req = urllib.request.Request(resource+"/token", data=data)
    try:
        with opener.open(req, timeout=30) as response:
            fresh = json.load(response)
        if (fresh["scope"] != OAUTH_SCOPE or fresh["token_type"] != "Bearer"
                or type(fresh["expires_in"]) is not int or not 0 < fresh["expires_in"] <= 3600
                or not re.fullmatch(r"va_[A-Za-z0-9_-]{43}", fresh["access_token"])
                or not re.fullmatch(r"vr_[A-Za-z0-9_-]{43}", fresh["refresh_token"])
                or fresh["refresh_token"] == grant.get("refresh_token")):
            raise ValueError("invalid_exchange")
        return fresh
    except Exception:
        raise PermissionError("reauthorization_required") from None


def _registration(client_id, client_secret):
    if (not isinstance(client_id, str) or not re.fullmatch(r"audit-[a-zA-Z0-9_-]{12,80}", client_id)
            or not isinstance(client_secret, str) or len(client_secret) < 32):
        raise ValueError("invalid_registration")


def _rotating_session(client_id, client_secret, vault, *, resource, exchange, connect, clock):
    _registration(client_id, client_secret)
    session = None
    current = None

    def call(tool, args):
        nonlocal current, session
        # The file vault serializes refresh across workers, including the network exchange.
        with getattr(vault, "rotation", nullcontext)():
            with vault() as state:
                if state.get("resource") != resource or state.get("client_id") != client_id:
                    raise PermissionError("invalid_audience")
                if state.get("uncertain"):
                    raise PermissionError("reauthorization_required")
                bearer = state["access_token"]
                token = None
                if state["expires_at"] <= clock()+75:
                    token = state["refresh_token"]
                    if not re.fullmatch(r"vr_[A-Za-z0-9_-]{43}", token):
                        raise PermissionError("invalid_refresh_token")
                    # Persist intent before network I/O. An ambiguous request is never replayed.
                    state["uncertain"] = True
            if token:
                start = clock()
                fresh = exchange(client_id, client_secret, grant_type="refresh_token", refresh_token=token)
                with vault() as state:
                    if not state.get("uncertain") or state.get("refresh_token") != token:
                        raise PermissionError("vault_changed")
                    bearer = fresh["access_token"]
                    state.update(access_token=bearer, refresh_token=fresh["refresh_token"],
                                 expires_at=start+fresh["expires_in"], uncertain=False)
        if current != bearer:
            session = connect(bearer)
            current = bearer
        return session(tool, args)

    return call


def rotating_session(client_id, client_secret, vault, *, clock=None):
    """Production entry point. The issuer, audience and MCP URL are immutable."""
    import time

    def exchange(id_, secret, **grant):
        return _exchange(PRODUCTION_RESOURCE, urllib.request.build_opener(NoRedirect), id_, secret, **grant)

    return _rotating_session(client_id, client_secret, vault, resource=PRODUCTION_RESOURCE,
                             exchange=exchange, connect=mcp_session, clock=clock or time.time)

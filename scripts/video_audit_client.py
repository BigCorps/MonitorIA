"""Private Linux agent helper. Inject the agent's OAuth MCP call; never a backend key."""
import fcntl
import hashlib
import json
import os
import re
import tempfile
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from uuid import UUID
from zoneinfo import ZoneInfo

STORAGE = "xwejfayeackbrilipgrj.supabase.co"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def direct_get(url):
    # No MCP bearer, cookies or admin credentials on the signed GET.
    request = urllib.request.Request(url, headers={"Accept-Encoding": "identity"})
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


def acknowledge(call, pending):
    receipt = json.loads(pending.read_text())
    if call("record_transfer", receipt).get("accepted") is not True:
        raise RuntimeError("ack_pending")
    pending.unlink()


def obtain(call, root, agent, audit_id, camera, kind, item, download=direct_get):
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
    target = folder / (digest+".mp4")
    pending = folder / (digest+".receipt")
    with os.fdopen(os.open(folder/(digest+".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if pending.is_symlink() or target.is_symlink():
            raise PermissionError("unsafe_cache")
        if pending.exists():
            acknowledge(call, pending)
        if target.exists() and target.stat().st_size == size and file_digest(target) == digest:
            cached = call("get_evidence", dict(args, action="reuse", cached_sha256=digest))["files"][0]
            if cached.get("reused") is not True or cached["sha256"] != digest or cached["file_id"] != args["file_id"]:
                raise PermissionError("invalid_cache_grant")
            return target, 0
        signed = call("get_evidence", dict(args, action="sign"))["files"][0]
        receipt = dict(audit_id=args["audit_id"], transfer_id=str(UUID(signed["transfer_id"])),
                       bytes=None, outcome="failed")
        temporary = None
        try:
            if (signed["file_id"] != args["file_id"] or signed["audit_id"] != args["audit_id"]
                    or signed["sha256"] != digest or signed["bytes"] != size):
                raise ValueError("manifest_changed")
            verify_url(signed["url"], args, kind, item)
            with download(signed["url"]) as response:
                if (response.status != 200 or response.headers.get_content_type() != "video/mp4"
                        or response.headers.get("Content-Encoding", "identity") != "identity"):
                    raise ValueError("invalid_response")
                receipt["bytes"] = 0
                with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
                    temporary = Path(f.name)
                    while block := response.read(1024*1024):
                        receipt["bytes"] += len(block)
                        if receipt["bytes"] > size:
                            raise ValueError("size_mismatch")
                        f.write(block)
                    f.flush()
                    os.fsync(f.fileno())
            if receipt["bytes"] != size or file_digest(temporary) != digest:
                raise ValueError("corrupt_file")
            os.replace(temporary, target)
            receipt.update(outcome="verified", sha256=digest)
        except Exception:
            # HTTP exceptions may contain a signed URL. Do not echo their text.
            if receipt["bytes"] is not None and receipt["bytes"] > size:
                receipt["bytes"] = None
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", dir=folder, delete=False) as f:
            json.dump(receipt, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name, pending)
        acknowledge(call, pending)
        if receipt["outcome"] != "verified":
            raise RuntimeError("download_failed")
        return target, receipt["bytes"]


def mcp_session(bearer):
    """Optional adapter for a vault-injected *private* OAuth token, never an admin key."""
    if not re.fullmatch(r"va_[A-Za-z0-9_-]{43}", bearer):
        raise ValueError("private_oauth_required")
    endpoint = "https://monitoria.cam/mcp/auditoria"
    opener = urllib.request.build_opener(NoRedirect)
    version = "2025-06-18"

    def send(method, params, notice=False):
        payload = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notice:
            payload["id"] = os.urandom(16).hex()
        req = urllib.request.Request(endpoint, data=json.dumps(payload).encode(), headers={
            "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": version, "Authorization": "Bearer "+bearer})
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
        if tool not in ("get_evidence", "record_transfer", "transfer_summary"):
            raise ValueError("unknown_tool")
        reply = send("tools/call", {"name": tool, "arguments": args})
        if reply.get("isError"):
            raise PermissionError("tool_rejected")
        return json.loads(reply["content"][0]["text"])
    return call

#!/usr/bin/env python3
"""Fail-closed, local-only MediaMTX HTTP auth for remote RTMP onboarding.

This component NEVER opens an external TCP port, adds nft rules, pairs an Agent,
or marks a customer ready. A privileged, separately gated firewall controller
must limit enrollment to a time-bound, per-tenant port. The first authorized
WAN IP is a *candidate*, not yet a pinned address: only a real H.264 stream
probe and a host firewall transition may promote the candidate to pinned.
"""
import argparse
import fcntl
from datetime import datetime, timezone
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
import time
import hmac

MAX_BODY = 4096
MAX_ENROLL_SECONDS = 600
CREDENTIAL_PATTERN = re.compile(r"^[A-Za-z0-9_-]{32,128}$")
USER_PATTERN = re.compile(r"^monpush_[0-9a-f]{12}$")
STATUSES = ("closed", "enrolling", "pinned")


class GateRejected(ValueError):
    pass


def public_ipv4(value):
    if not isinstance(value, str):
        raise GateRejected("invalid_public_ip")
    try:
        address = ipaddress.IPv4Address(value)
    except ipaddress.AddressValueError as err:
        raise GateRejected("invalid_public_ip") from err
    if not address.is_global or address.is_multicast or address.is_reserved:
        raise GateRejected("invalid_public_ip")
    return str(address)


def check_state(state):
    if not isinstance(state, dict) or set(state) != {
        "version", "user", "secretSha256", "phase", "expiresAt", "candidateIp", "pinnedIp"
    }:
        raise GateRejected("invalid_state")
    if state["version"] != 1 or state["phase"] not in STATUSES:
        raise GateRejected("invalid_state")
    if not isinstance(state["user"], str) or not USER_PATTERN.fullmatch(state["user"]):
        raise GateRejected("invalid_state")
    if not isinstance(state["secretSha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", state["secretSha256"]):
        raise GateRejected("invalid_state")
    if type(state["expiresAt"]) is not int or state["expiresAt"] < 0:
        raise GateRejected("invalid_state")
    for key in ("candidateIp", "pinnedIp"):
        if state[key] is not None:
            public_ipv4(state[key])
    if state["phase"] == "pinned" and (state["pinnedIp"] is None or state["candidateIp"] != state["pinnedIp"]):
        raise GateRejected("invalid_state")
    if state["phase"] != "pinned" and state["pinnedIp"] is not None:
        raise GateRejected("invalid_state")
    return state


def new_state(user, secret):
    if not USER_PATTERN.fullmatch(user) or not CREDENTIAL_PATTERN.fullmatch(secret):
        raise GateRejected("invalid_credentials")
    return check_state({
        "version": 1, "user": user, "secretSha256": hashlib.sha256(secret.encode("ascii")).hexdigest(),
        "phase": "closed", "expiresAt": 0, "candidateIp": None, "pinnedIp": None,
    })


def write_state(path, state):
    path = Path(path)
    check_state(state)
    if path.is_symlink():
        raise GateRejected("symlink_refused")
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".remote-auth-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf8") as handle:
            os.fchmod(handle.fileno(), 0o600)
            json.dump(state, handle, separators=(",", ":"), sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def load_state(path):
    path = Path(path)
    if path.is_symlink():
        raise GateRejected("symlink_refused")
    if path.stat().st_mode & 0o077:
        raise GateRejected("insecure_state_permissions")
    if path.stat().st_size > 2048:
        raise GateRejected("oversized_state")
    return check_state(json.loads(path.read_text(encoding="utf8")))


def open_enrollment(state, now, seconds=600):
    if type(seconds) is not int or seconds < 1 or seconds > MAX_ENROLL_SECONDS:
        raise GateRejected("invalid_enrollment_period")
    if state["phase"] == "pinned":
        raise GateRejected("pinned_enrollment_requires_authorized_reset")
    return check_state({**state, "phase": "enrolling", "expiresAt": int(now) + seconds,
                        "candidateIp": None, "pinnedIp": None})


def handle_authorization(state, request, now):
    """Returns (authorized, updated_state); never trusts caller clock or source IP header."""
    check_state(state)
    if not isinstance(request, dict) or len(request) > 15:
        return False, state
    action, protocol, path = (request.get(k) for k in ("action", "protocol", "path"))
    ip = request.get("ip")
    if action == "read" and protocol == "rtsp" and path == "stream0" and ip in ("127.0.0.1", "10.253.0.1"):
        # No public RTSP access: only internal Agent discovery.
        return True, state
    if action != "publish" or protocol != "rtmp" or path != "stream0":
        return False, state
    user, password = request.get("user"), request.get("password")
    if not isinstance(user, str) or not isinstance(password, str):
        return False, state
    if len(user) > 128 or len(password) > 256:
        return False, state
    username_ok = hmac.compare_digest(user, state["user"])
    secret_ok = hmac.compare_digest(hashlib.sha256(password.encode("utf8")).hexdigest(), state["secretSha256"])
    if not (username_ok and secret_ok):
        return False, state
    try:
        address = public_ipv4(ip)
    except GateRejected:
        return False, state
    if state["phase"] == "pinned":
        return hmac.compare_digest(address, state["pinnedIp"]), state
    if state["phase"] != "enrolling" or int(now) >= state["expiresAt"]:
        return False, state
    if state["candidateIp"] is not None:
        return hmac.compare_digest(address, state["candidateIp"]), state
    updated = check_state({**state, "candidateIp": address})
    return True, updated


def authorize_file(path, request, now=None):
    """Serialize first-publisher selection under an advisory lock."""
    lockpath = Path(str(path) + ".lock")
    if lockpath.is_symlink():
        raise GateRejected("symlink_refused")
    with open(lockpath, "a+", encoding="utf8") as lock:
        os.fchmod(lock.fileno(), 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = load_state(path)
        allowed, new = handle_authorization(state, request, time.time() if now is None else now)
        if new != state:
            write_state(path, new)
        return allowed


def make_handler(path):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/auth" or self.client_address[0] != "127.0.0.1":
                self.send_error(403)
                return
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if n < 2 or n > MAX_BODY:
                    self.send_error(413)
                    return
                body = json.loads(self.rfile.read(n))
                status = 200 if authorize_file(path, body) else 403
                response = b""
                if status == 200 and isinstance(body, dict) and body.get("action") == "publish":
                    # Enrolling publishers may hold a connection open; instruct
                    # the *MediaMTX* server to terminate it at the same hard
                    # deadline as nft's temporary allowlist. A pinned connection
                    # is allowed to reconnect with an unbounded session.
                    current = load_state(path)
                    if current["phase"] == "enrolling":
                        expiry = datetime.fromtimestamp(current["expiresAt"], timezone.utc)
                        response = json.dumps({"expireAt":expiry.isoformat().replace("+00:00","Z")}).encode("utf8")
            except (OSError, ValueError, GateRejected, json.JSONDecodeError):
                status = 403
                response = b""
            self.send_response(status)
            if response:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            if response:
                self.wfile.write(response)
        def do_GET(self):
            self.send_error(405)
        def log_message(self, *_args):
            # Never log credential-bearing HTTP request contents.
            return
    return Handler


def serve(path):
    # 127.0.0.1 is within the installation-specific network namespace only.
    server = ThreadingHTTPServer(("127.0.0.1", 18483), make_handler(path))
    server.serve_forever(poll_interval=0.25)


def main():
    parser = argparse.ArgumentParser(description="Local private RTMP publisher authentication")
    parser.add_argument("command", choices=["serve", "init"])
    parser.add_argument("--state", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "serve":
        serve(args.state)
    else:
        if not sys.stdin.isatty() or args.state.exists():
            raise GateRejected("interactive_initialization_required")
        import getpass
        user = "monpush_" + secrets.token_hex(6)
        secret = getpass.getpass("Create 32-128 character publisher password (hidden): ")
        write_state(args.state, new_state(user, secret))
        print("Gate initialized in CLOSED state; username:", user,
              "- no network or firewall changed. Do not send credentials in chat.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, GateRejected, ValueError):
        print("Remote gate rejected; no external port was opened.", file=sys.stderr)
        sys.exit(1)

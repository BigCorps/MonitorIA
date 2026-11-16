#!/usr/bin/env python3
"""Generate a *staged*, not activated, MediaMTX RTMP/RTMPS publisher configuration.

The staged allowlisted RTMP mode matches the Intelbras Mibo pilot
(public RTMP source IP allowlist + internal auth), but plain RTMP is NOT
confidential over the internet. Restrict access by both IP and publish key.

This helper never opens sockets, deploys systemd units, changes firewall rules or
replaces the existing pull relay. Live ingress is controlled separately by cloudctl's deny-by-default host and tenant firewall. The approved public origin IP and physical camera path must still be verified before activation.
"""
import argparse
import getpass
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile


class PushPreflightError(ValueError):
    pass


def publisher_credentials(user: str, secret: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,40}", user):
        raise PushPreflightError("invalid_publisher_user")
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", secret):
        raise PushPreflightError("invalid_publisher_secret")


def build_media_config(
    *,
    mode: str,
    publisher_user: str,
    publisher_secret: str,
    slot: int = 0,
    certificate: str = "",
    private_key: str = "",
    publisher_ip: str = "",
) -> dict:
    """Build an inert configuration, using a single authenticated publisher."""
    publisher_credentials(publisher_user, publisher_secret)
    if mode not in ("loopback-test", "staged-rtmps", "staged-ip-allowlisted-rtmp", "staged-remote-enrollment"):
        raise PushPreflightError("unsupported_mode")
    if mode == "loopback-test":
        if slot or certificate or private_key or publisher_ip:
            raise PushPreflightError("loopback_does_not_accept_public_configuration")
        rtsp_bind = "127.0.0.1:18554"
        rtmp_bind = "127.0.0.1:11935"
        rtmps_bind = "127.0.0.1:11937"
    else:
        if mode == "staged-ip-allowlisted-rtmp":
            try:
                address = ipaddress.IPv4Address(publisher_ip)
            except (ValueError, ipaddress.AddressValueError):
                raise PushPreflightError("invalid_publisher_ip") from None
            if not address.is_global or address.is_multicast or address.is_reserved:
                raise PushPreflightError("public_publisher_ip_required")
            if certificate or private_key:
                raise PushPreflightError("tls_parameters_not_for_plain_rtmp")
        elif publisher_ip:
            raise PushPreflightError("unexpected_publisher_ip")
        if mode == "staged-remote-enrollment" and (certificate or private_key):
            raise PushPreflightError("remote_auth_requires_no_tls_parameters")
        if type(slot) is not int or not 1 <= slot <= 200:
            raise PushPreflightError("invalid_slot")
        if mode == "staged-rtmps":
            for item in (certificate, private_key):
                if not item.startswith("/") or any(c in item for c in "\n\r\t\0"):
                    raise PushPreflightError("invalid_tls_path")
            if certificate == private_key:
                raise PushPreflightError("invalid_tls_paths")
        rtsp_bind = "10.253.0.1:8554"
        rtmp_bind = "10.254.%d.2:1935" % slot
        rtmps_bind = "10.254.%d.2:1937" % slot

    conf = {
        "logLevel": "error", "logDestinations": ["stdout"],
        "api": False, "metrics": False, "pprof": False,
        "playback": False, "hls": False, "webrtc": False,
        "srt": False, "moq": False,
        "rtsp": True, "rtspAddress": rtsp_bind,
        "rtspTransports": ["tcp"],
        "rtmp": True, "rtmpAddress": rtmp_bind,
        "rtmpsAddress": rtmps_bind,
        "rtmpEncryption": "strict" if mode == "staged-rtmps" else "no",
        "authMethod": "internal",
        "authInternalUsers": [
            {
                "user": publisher_user,
                "pass": publisher_secret,
                "ips": (["127.0.0.1"] if mode == "loopback-test" else
                        [publisher_ip] if mode == "staged-ip-allowlisted-rtmp" else []),
                "permissions": [{"action": "publish", "path": "stream0"}],
            },
            {
                "user": "any", "pass": "",
                "ips": ["127.0.0.1"] if mode == "loopback-test" else ["127.0.0.1", "10.253.0.1"],
                "permissions": [{"action": "read", "path": "stream0"}],
            },
        ],
        "paths": {"stream0": {"source": "publisher", "overridePublisher": False}},
    }
    if mode == "staged-rtmps":
        conf["rtmpServerCert"] = certificate
        conf["rtmpServerKey"] = private_key
    elif mode == "staged-remote-enrollment":
        # The HTTP listener binds ONLY to loopback inside this tenant namespace.
        # An external enrollment port remains closed until nft timed allowlist
        # is deliberately opened by a separate authorized host controller.
        conf.pop("authInternalUsers")
        conf["authMethod"] = "http"
        conf["authHTTPAddress"] = "http://127.0.0.1:18483/auth"
    return conf


def save_staged_config(path: Path, configuration: dict) -> None:
    """Write secret-bearing JSON (valid YAML syntax) atomically, mode 0600."""
    if path.is_symlink():
        raise PushPreflightError("symlink_rejected")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".rtmp-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as file:
            os.fchmod(file.fileno(), 0o600)
            json.dump(configuration, file, separators=(",", ":"), sort_keys=True)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["loopback-test", "staged-rtmps", "staged-ip-allowlisted-rtmp", "staged-remote-enrollment"], required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--slot", type=int, default=0)
    parser.add_argument("--cert", default="")
    parser.add_argument("--key", default="")
    parser.add_argument("--publisher-ip", default="")
    args = parser.parse_args()
    if not sys.stdin.isatty():
        raise PushPreflightError("local_interactive_terminal_required")
    user = "monpush_" + secrets.token_hex(6)
    password = getpass.getpass("Temporary publisher secret (min 32 alphanumeric, not echoed): ")
    config = build_media_config(
        mode=args.mode, publisher_user=user, publisher_secret=password,
        slot=args.slot, certificate=args.cert, private_key=args.key,
        publisher_ip=args.publisher_ip,
    )
    save_staged_config(args.output, config)
    print("Staged config written locally (0600). No port opened, no service installed, no camera paired.")
    print("External listener is NOT enabled: require verified origin-IP allowlist, tenant DNAT/namespace firewall and camera path proof before activation.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, PushPreflightError):
        print("Preflight rejected. Nothing activated; verify required inputs locally.", file=sys.stderr)
        sys.exit(1)

#!/usr/bin/env python3
"""Operator-only remote RTMP enrollment controller for the new DataVirtua VPS.

No camera contact except a 10-second local RTSP probe inside its tenant netns.
Default firewall remains closed: explicit open has 600-second NFT timeout;
pin requires H264 evidence and a candidate from authenticated HTTP.
No pairing/trials/password disclosure. Does not touch Dreams or Emerson.
"""
import argparse
import fcntl
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import pwd
import subprocess
import sys
import time

HOST = "vm-monitoria-cloud-01.vps.datavirtua.com.br"
ROOT = Path("/etc/monitoria-cloud")
GATES = Path("/var/lib/monitoria-cloud-gates")
BIN = Path("/opt/monitoria-cloud/agent-1.0.6")

def load_gate():
    spec = importlib.util.spec_from_file_location("cloud_remote_gate",
              Path(__file__).with_name("remote-rtmp-gate.py"))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result

def gate_user(identity):
    return "mg" + identity.replace("-", "")[:23]

def find_remote(spec, identity):
    if len(spec.get("installations", [])) > 6:
        raise ValueError("installation_limit")
    rows = [x for x in spec.get("installations", []) if x.get("installationId") == identity]
    if len(rows) != 1:
        raise ValueError("unknown_installation")
    row = rows[0]
    if len(row.get("sources", [])) != 1:
        raise ValueError("wrong_source_count")
    src = row["sources"][0]
    if src.get("protocol") != "rtmp_push_remote" or src.get("address") != "pending":
        raise ValueError("not_remote_enrollment")
    slot = row["networkSlot"]
    if type(slot) is not int or not 1 <= slot <= 200 or src.get("port") != 20000 + slot:
        raise ValueError("invalid_slot")
    return row

def nft_element(row, ip=None):
    slot = row["networkSlot"]
    destination = "10.254.%d.2" % slot
    if ip is None:
        return destination + " . 1935 timeout 600s"
    address = str(ipaddress.IPv4Address(ip))
    if not ipaddress.IPv4Address(address).is_global:
        raise ValueError("invalid_candidate_ip")
    return address + " . " + destination + " . 1935"

def nft_command(set_name, element, action):
    if set_name not in ("remote_enroll", "remote_pinned") or action not in ("add", "delete"):
        raise ValueError("invalid_nft_action")
    if "\n" in element or "{" in element:
        raise ValueError("invalid_nft_element")
    return ["nft", action, "element", "inet", "monitoria_cloud",
            set_name, "{ " + element + " }"]

def execute(args, *, timeout=12, capture=False):
    return subprocess.run(args, check=True, timeout=timeout,
          stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
          stderr=subprocess.DEVNULL, text=capture)

def check_host():
    if os.geteuid() != 0 or os.uname().nodename != HOST:
        raise ValueError("authorized_host_required")
    if not (ROOT / "firewall-approved").exists() or not (ROOT / "host-secured").exists():
        raise ValueError("ssh_hardening_and_firewall_approval_required")
    secured = json.loads((ROOT / "host-secured").read_text())
    approved = json.loads((ROOT / "firewall-approved").read_text())
    if not secured.get("hardenId") or approved.get("hardenId") != secured["hardenId"] or (
        approved.get("admin") != secured.get("admin") or
        approved.get("sshCidr") != secured.get("sshCidr") or
        approved.get("postHardenKeyLogin") is not True
    ):
        raise ValueError("stale_or_unverified_firewall_approval")

def load_installation(identity):
    sys.path.insert(0, str(Path(__file__).parent))
    from cloudctl import checked_uuid, validate
    checked_uuid(identity)
    spec = validate(json.loads((ROOT / "inventory.json").read_text()))
    return find_remote(spec, identity)

def state_path(identity):
    return GATES / identity / "state.json"

def pinned_path(identity):
    return ROOT / identity / "pinned-origin.json"

def with_state_lock(identity, callback):
    gate = load_gate()
    path = state_path(identity)
    lockpath = Path(str(path) + ".lock")
    if lockpath.is_symlink():
        raise ValueError("symlinked_gate_lock_rejected")
    fd = os.open(lockpath, os.O_RDWR | os.O_NOFOLLOW)
    with os.fdopen(fd, "r+", encoding="utf8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = gate.load_state(path)
        return callback(gate, path, state)

def replace_gate_state(identity, gate, path, state):
    gate.write_state(path, state)
    uid = pwd.getpwnam(gate_user(identity)).pw_uid
    os.chown(path, uid, uid)

def check_runtime(identity):
    for kind in ("remote-gate", "media"):
        unit = "monitoria-cloud-" + kind + "-" + identity + ".service"
        execute(["systemctl", "is-active", "--quiet", unit])
    execute(["nft", "list", "set", "inet", "monitoria_cloud", "remote_enroll"])
    execute(["nft", "list", "set", "inet", "monitoria_cloud", "remote_pinned"])

def open_window(identity):
    check_host()
    row = load_installation(identity)
    check_runtime(identity)
    def operation(gate, path, state):
        if state["phase"] == "pinned":
            raise ValueError("pinned_reenrollment_requires_explicit_reset")
        if state["phase"] == "enrolling" and int(time.time()) < state["expiresAt"]:
            raise ValueError("enrollment_already_open")
        replacement = gate.open_enrollment(state, int(time.time()), 600)
        replace_gate_state(identity, gate, path, replacement)
        try:
            execute(nft_command("remote_enroll", nft_element(row), "add"))
        except subprocess.CalledProcessError:
            replace_gate_state(identity, gate, path, {**replacement, "phase": "closed", "expiresAt": 0, "candidateIp": None})
            raise
        return replacement["expiresAt"]
    return with_state_lock(identity, operation)

def verify_video(identity):
    """Actual H264 proof via private RTSP only; never connect to public camera URL."""
    probe = BIN / "ffmpeg/ffprobe"
    library = BIN / "ffmpeg/lib"
    if not probe.is_file() or not library.is_dir():
        raise ValueError("approved_ffprobe_required")
    result = subprocess.run(
      ["ip", "netns", "exec", "mc-" + identity, "env",
       "LD_LIBRARY_PATH=" + str(library), str(probe),
       "-hide_banner", "-v", "error", "-rtsp_transport", "tcp",
       "-read_intervals", "%+#3", "-count_packets",
       "-show_entries", "stream=codec_name,nb_read_packets", "-of", "json",
       "rtsp://10.253.0.1:8554/stream0"],
      check=True, capture_output=True, text=True, timeout=10)
    streams = json.loads(result.stdout).get("streams", [])
    if not any(s.get("codec_name") == "h264" and
               str(s.get("nb_read_packets", "")).isdigit() and
               int(s["nb_read_packets"]) >= 1 for s in streams):
        raise ValueError("real_h264_proof_missing")

def pin_verified(identity):
    check_host()
    row = load_installation(identity)
    check_runtime(identity)
    def operation(gate, path, state):
        now = int(time.time())
        if state["phase"] != "enrolling" or now >= state["expiresAt"] or not state["candidateIp"]:
            raise ValueError("no_active_authenticated_source")
        origin = gate.public_ipv4(state["candidateIp"])
        verify_video(identity)
        # Root-owned receipt reconstructs firewall at reboot; never save broad admission.
        pinned = {"version": 1, "installationId": identity, "ip": origin}
        from cloudctl import atomic
        location = pinned_path(identity)
        if location.exists():
            raise ValueError("source_already_pinned")
        atomic(location, json.dumps(pinned, sort_keys=True) + "\n", 0o600)
        execute(nft_command("remote_pinned", nft_element(row, origin), "add"))
        replace_gate_state(identity, gate, path, {**state, "phase": "pinned", "pinnedIp": origin})
        # Expired broad element may be absent. In either case it expires <=600s.
        try:
            execute(nft_command("remote_enroll", "10.254.%d.2 . 1935" % row["networkSlot"], "delete"))
        except subprocess.CalledProcessError:
            pass
        return origin
    return with_state_lock(identity, operation)

def close_window(identity):
    check_host()
    row = load_installation(identity)
    def operation(gate, path, state):
        if state["phase"] == "pinned":
            raise ValueError("cannot_close_pinned_enrollment")
        replace_gate_state(identity, gate, path, {**state, "phase": "closed",
                           "expiresAt": 0, "candidateIp": None})
        try:
            execute(nft_command("remote_enroll", "10.254.%d.2 . 1935" % row["networkSlot"], "delete"))
        except subprocess.CalledProcessError:
            pass
    return with_state_lock(identity, operation)

def restore_pins():
    """Called only after firewall rules have been reloaded fail-closed at boot."""
    sys.path.insert(0, str(Path(__file__).parent))
    from cloudctl import validate
    spec = validate(json.loads((ROOT / "inventory.json").read_text()))
    restored = 0
    for row in spec["installations"]:
        identity = row["installationId"]
        if row["sources"][0]["protocol"] != "rtmp_push_remote":
            continue
        receipt = pinned_path(identity)
        if not receipt.exists():
            continue
        p = json.loads(receipt.read_text())
        if set(p) != {"version", "installationId", "ip"} or p["version"] != 1 or p["installationId"] != identity:
            raise ValueError("invalid_pin_receipt")
        origin = load_gate().public_ipv4(p["ip"])
        state = load_gate().load_state(state_path(identity))
        if state["phase"] != "pinned" or state["pinnedIp"] != origin:
            raise ValueError("state_pin_mismatch")
        execute(nft_command("remote_pinned", nft_element(row, origin), "add"))
        restored += 1
    return restored

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["open", "pin", "close", "restore"])
    parser.add_argument("--installation")
    args = parser.parse_args()
    check_host()
    if args.action == "restore":
        restored = restore_pins()
        print("Restored verified tenant origin pins:", restored)
    else:
        if not args.installation:
            raise ValueError("real_installation_id_required")
        if args.action == "open":
            expiry = open_window(args.installation)
            print("Temporary per-tenant enrollment opened for <=600s; expiresEpoch:", expiry)
        elif args.action == "pin":
            pin_verified(args.installation)
            print("Real H264 verified; authenticated origin pinned and temporary admission closed.")
        else:
            close_window(args.installation)
            print("Remote admission closed; no source pinned.")

if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.TimeoutExpired, subprocess.CalledProcessError):
        print("Remote RTMP operator gate failed closed; inspect local preconditions.", file=sys.stderr)
        sys.exit(1)

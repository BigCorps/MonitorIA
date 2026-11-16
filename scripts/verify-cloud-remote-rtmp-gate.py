#!/usr/bin/env python3
"""Synthetic remote RTMP publish through a private veth, not the internet.

Linux CI creates an isolated network namespace with public-looking addresses
that exist ONLY on a temporary, locally connected veth. No cloud server, real
camera or firewall is touched. Tests real MediaMTX v1.21.1 HTTP authorization.
"""
import importlib.util
import json
from pathlib import Path
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer

SCRIPT_DIR = Path(__file__).resolve().parents[1]
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

gate = load("remote_gate", SCRIPT_DIR / "infra/cloud-assisted/remote-rtmp-gate.py")
pre = load("remote_preflight", SCRIPT_DIR / "infra/cloud-assisted/rtmp-push-preflight.py")

def cmd(args, timeout=10, check=True):
    return subprocess.run(args, timeout=timeout, check=check,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode

def wait_port(port):
    for _ in range(75):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("media_not_listening")

def rtsp_h264(ffprobe):
    deadline = time.monotonic() + 9
    while time.monotonic() < deadline:
        try:
            result = subprocess.run(
                [ffprobe, "-hide_banner", "-v", "error", "-rtsp_transport", "tcp",
                 "-read_intervals", "%+#3", "-count_packets",
                 "-show_entries", "stream=codec_name,nb_read_packets", "-of", "json",
                 "rtsp://127.0.0.1:18564/stream0"],
                capture_output=True, text=True, timeout=3,
            )
            if result.returncode == 0:
                rows = json.loads(result.stdout).get("streams", [])
                if any(x.get("codec_name") == "h264" and
                       str(x.get("nb_read_packets", "")).isdigit() and
                       int(x["nb_read_packets"]) >= 1 for x in rows):
                    return
        except (subprocess.TimeoutExpired, json.JSONDecodeError):
            pass
        time.sleep(0.2)
    raise RuntimeError("no_H264_from_remote_publisher")

def send(ffmpeg, user, password, seconds, good):
    url = ("rtmp://11.12.13.13:11945/stream0?user=" +
           user + "&pass=" + password)
    args = ["ip", "netns", "exec", "mc-smoke", ffmpeg,
            "-nostdin", "-hide_banner", "-loglevel", "error", "-re",
            "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10",
            "-an", "-t", str(seconds), "-c:v", "libx264",
            "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-f", "flv", url]
    p = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not good:
        code = p.wait(timeout=10)
        if code == 0:
            raise RuntimeError("incorrect_credentials_accepted")
    return p

def run(binary, ffmpeg, ffprobe):
    if os.geteuid() != 0:
        raise RuntimeError("only_privileged_disposable_CI_namespace")
    user = "monpush_" + secrets.token_hex(6)
    password = secrets.token_hex(32)
    state = gate.new_state(user, password)
    state = gate.open_enrollment(state, int(time.time()), seconds=60)
    with tempfile.TemporaryDirectory(prefix="monitoria-auth-smoke-") as folder:
        folder = Path(folder)
        statepath = folder / "gate.json"
        gate.write_state(statepath, state)
        config = pre.build_media_config(
            mode="staged-remote-enrollment",
            publisher_user=user, publisher_secret=password, slot=1,
        )
        # Replace strictly isolated namespace IPs with temporary veth and loopback
        # for the disposable CI process; do not use this config in production.
        config["rtmpAddress"] = "11.12.13.13:11945"
        config["rtspAddress"] = "127.0.0.1:18564"
        config["rtmpsAddress"] = "127.0.0.1:11946"
        conf = folder / "mediamtx.yml"
        pre.save_staged_config(conf, config)
        server = None
        http = None
        sender = None
        try:
            cmd(["ip", "netns", "add", "mc-smoke"])
            cmd(["ip", "link", "add", "mc-smoke-h", "type", "veth", "peer",
                 "name", "mc-smoke-g"])
            cmd(["ip", "link", "set", "mc-smoke-g", "netns", "mc-smoke"])
            cmd(["ip", "addr", "add", "11.12.13.13/30", "dev", "mc-smoke-h"])
            cmd(["ip", "link", "set", "mc-smoke-h", "up"])
            cmd(["ip", "netns", "exec", "mc-smoke", "ip", "addr", "add",
                 "11.12.13.14/30", "dev", "mc-smoke-g"])
            cmd(["ip", "netns", "exec", "mc-smoke", "ip", "link", "set",
                 "mc-smoke-g", "up"])
            cmd(["ip", "netns", "exec", "mc-smoke", "ip", "link", "set", "lo", "up"])

            http = ThreadingHTTPServer(("127.0.0.1", 18483), gate.make_handler(statepath))
            thread = threading.Thread(target=http.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
            thread.start()
            server = subprocess.Popen([binary, str(conf)], stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL)
            wait_port(18564)

            send(ffmpeg, user, "incorrect_secret", 3, good=False)
            if gate.load_state(statepath)["candidateIp"] is not None:
                raise RuntimeError("wrong_secret_claimed_source")

            sender = send(ffmpeg, user, password, 8, good=True)
            rtsp_h264(ffprobe)
            if gate.load_state(statepath)["candidateIp"] != "11.12.13.14":
                raise RuntimeError("source_public_ip_not_discovered")
            sender.wait(timeout=12)
            if sender.returncode != 0:
                raise RuntimeError("authorized_publish_failed")
            # Reopen a fresh synthetic window for an extended publisher and
            # prove that the real MediaMTX binary terminates the session when
            # expireAt arrives, even if conntrack is still ESTABLISHED.
            time.sleep(1.0)
            gate.write_state(statepath, gate.open_enrollment(
                gate.new_state(user, password), int(time.time()), seconds=6))
            sender = send(ffmpeg, user, password, 25, good=True)
            wait_until = time.monotonic() + 3
            while time.monotonic() < wait_until:
                if gate.load_state(statepath)["candidateIp"] == "11.12.13.14":
                    break
                if sender.poll() is not None:
                    raise RuntimeError("expiry_publisher_failed_to_connect")
                time.sleep(0.1)
            if gate.load_state(statepath)["candidateIp"] != "11.12.13.14":
                raise RuntimeError("expiry_publisher_not_authenticated")
            # MediaMTX must disconnect the sender before it could naturally
            # finish 25 seconds of video. No output/secret is printed.
            try:
                sender.wait(timeout=12)
            except subprocess.TimeoutExpired as err:
                raise RuntimeError("media_ignored_expireAt") from err
            if gate.handle_authorization(
                gate.load_state(statepath),
                {"action":"publish","protocol":"rtmp","path":"stream0",
                 "ip":"11.12.13.14","user":user,"password":password},
                time.time(),
            )[0]:
                raise RuntimeError("expired_gate_still_authorized")
        finally:
            if sender and sender.poll() is None:
                sender.terminate()
                try: sender.wait(timeout=3)
                except subprocess.TimeoutExpired: sender.kill(); sender.wait()
            if server:
                server.terminate()
                try: server.wait(timeout=3)
                except subprocess.TimeoutExpired: server.kill();server.wait()
            if http:
                http.shutdown();http.server_close()
            cmd(["ip", "netns", "del", "mc-smoke"], check=False)
            cmd(["ip", "link", "del", "mc-smoke-h"], check=False)
    print("PASS: remote RTMP auth, H264 packets via RTSP, observed source and MediaMTX expireAt session closure; no public listener or VPS changes.")

if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: verify-cloud-remote-rtmp-gate.py MEDIAMTX FFMPEG FFPROBE")
    try:
        run(*sys.argv[1:])
    except Exception as exc:
        # Only constant predefined messages are safe to print to CI.
        known = {"media_ignored_expireAt", "expiry_publisher_failed_to_connect",
                 "expiry_publisher_not_authenticated", "expired_gate_still_authorized",
                 "source_public_ip_not_discovered", "no_H264_from_remote_publisher",
                 "incorrect_credentials_accepted", "authorized_publish_failed",
                 "wrong_secret_claimed_source", "media_not_listening",
                 "only_privileged_disposable_CI_namespace"}
        reason = str(exc) if isinstance(exc, RuntimeError) and str(exc) in known else type(exc).__name__
        print("FAIL: isolated remote-gate integration:", reason, file=sys.stderr)
        sys.exit(1)

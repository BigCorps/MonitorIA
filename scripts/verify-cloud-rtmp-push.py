#!/usr/bin/env python3
"""Offline functional loopback smoke for pinned MediaMTX RTMP push. Never opens public ports."""
import argparse
import importlib.util
import json
import os
import re
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time

PRE = Path(__file__).resolve().parents[1] / "infra/cloud-assisted/rtmp-push-preflight.py"
spec = importlib.util.spec_from_file_location("monitoria_rtmp_preflight", PRE)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def wait_port(port, timeout=8):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                return
        except OSError:
            time.sleep(0.15)
    raise RuntimeError("loopback_media_listener_unavailable")


def sender_args(ffmpeg, url, duration):
    return [
        ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error",
        "-re", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10",
        "-t", str(duration), "-an", "-c:v", "libx264", "-preset", "ultrafast",
        "-pix_fmt", "yuv420p", "-f", "flv", url,
    ]


def probe_rtsp(ffprobe, publisher=None, max_seconds=12):
    deadline = time.monotonic() + max_seconds
    while time.monotonic() < deadline:
        if publisher is not None and publisher.poll() is not None and publisher.returncode != 0:
            raise RuntimeError("publisher_process_exited_nonzero")
        try:
            result = subprocess.run(
                [ffprobe, "-hide_banner", "-v", "error", "-rtsp_transport", "tcp",
                 "-read_intervals", "%+#3", "-count_packets",
                 "-show_entries", "stream=codec_name,nb_read_packets",
                 "-of", "json", "rtsp://127.0.0.1:18554/stream0"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=3, check=False, text=True,
            )
            if result.returncode == 0:
                details = json.loads(result.stdout)
                if any(s.get("codec_name") == "h264" and
                       str(s.get("nb_read_packets", "")).isdigit() and
                       int(s["nb_read_packets"]) >= 1
                       for s in details.get("streams", [])):
                    return
        except (subprocess.TimeoutExpired, json.JSONDecodeError):
            pass
        time.sleep(0.2)
    raise RuntimeError("no_h264_stream_seen_through_rtsp")


def run(media, ffmpeg, ffprobe):
    if not all(Path(x).is_file() for x in (media, ffmpeg, ffprobe)):
        raise RuntimeError("required_local_binaries_missing")
    user = "monpush_" + secrets.token_hex(6)
    secret = secrets.token_hex(32)
    wrong = secrets.token_hex(32)
    config = mod.build_media_config(mode="loopback-test",
                                    publisher_user=user, publisher_secret=secret)
    config["logLevel"] = "debug" # disposable CI only; production remains error
    with tempfile.TemporaryDirectory(prefix="monitoria-rtmp-synthetic-") as temp:
        conf = Path(temp) / "mediamtx.yml"
        mod.save_staged_config(conf, config)
        media_log = open(Path(temp) / "media-synthetic.log", "w+")
        sender_log = open(Path(temp) / "sender-synthetic.log", "w+")
        server = subprocess.Popen([media, str(conf)], cwd=temp,
                                  stdout=media_log, stderr=media_log)
        try:
            wait_port(11935)
            # Wrong credentials must not be able to publish.
            bad_url = "rtmp://127.0.0.1:11935/stream0?user=" + user + "&pass=" + wrong
            bad = subprocess.run(sender_args(ffmpeg, bad_url, 2),
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 timeout=12, check=False)
            if bad.returncode == 0:
                raise RuntimeError("unauthorized_publish_succeeded")
            # Allow RTMP server cleanup of the deliberately rejected publisher
            # before trying a valid session on the same exact stream path.
            time.sleep(1.5)
            url = "rtmp://127.0.0.1:11935/stream0?user=" + user + "&pass=" + secret
            for attempt in range(2):
                sender = subprocess.Popen(sender_args(ffmpeg, url, 16),
                                          stdout=subprocess.DEVNULL,
                                          stderr=sender_log)
                try:
                    try:
                        probe_rtsp(ffprobe, publisher=sender)
                    except RuntimeError as reason:
                        if str(reason) in ("publisher_process_exited_nonzero", "no_h264_stream_seen_through_rtsp"):
                            raise RuntimeError("attempt_%d_%s" % (attempt+1,str(reason))) from None
                        raise
                    sender.wait(timeout=22)
                    if sender.returncode != 0:
                        raise RuntimeError("authorized_publish_failed")
                finally:
                    if sender.poll() is None:
                        sender.terminate()
                        try: sender.wait(timeout=2)
                        except subprocess.TimeoutExpired: sender.kill(); sender.wait()
                # Ensure publisher is released before the second connection.
                time.sleep(1.25)
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
            # Only synthetic credentials exist here. Still redact all URL
            # query values to ensure no credential can enter CI logs.
            for label, fh in [("media", media_log), ("ffmpeg", sender_log)]:
                fh.flush()
                fh.seek(0)
                lines = fh.read().splitlines()[-40:]
                scrubbed = []
                for line in lines:
                    line = re.sub(r"(?i)(pass=|user=)[^&\\s]+", r"\1[REDACTED]", line)
                    line = line.replace(secret, "[SECRET]").replace(wrong, "[SECRET]").replace(user, "[USER]")
                    scrubbed.append(line[:400])
                print("CI synthetic " + label + " events: " + " | ".join(scrubbed)[-3500:], file=sys.stderr)
            raise
        finally:
            server.terminate()
            try: server.wait(timeout=3)
            except subprocess.TimeoutExpired: server.kill(); server.wait()
            media_log.close()
            sender_log.close()
    print("PASS: loopback-only MediaMTX RTMP authentication, H264-to-RTSP, reconnect (2 cycles); no public ports.")


if __name__ == "__main__":
    arg = argparse.ArgumentParser()
    arg.add_argument("--mediamtx", required=True)
    arg.add_argument("--ffmpeg", default="/usr/bin/ffmpeg")
    arg.add_argument("--ffprobe", default="/usr/bin/ffprobe")
    options = arg.parse_args()
    try:
        run(options.mediamtx, options.ffmpeg, options.ffprobe)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        allowed = {"loopback_media_listener_unavailable", "no_h264_stream_seen_through_rtsp",
                   "authorized_publish_failed", "unauthorized_publish_succeeded",
                   "required_local_binaries_missing"}
        reason = (str(error) if isinstance(error, RuntimeError) and
                  (str(error) in allowed or
                   str(error) in {"attempt_1_publisher_process_exited_nonzero",
                                   "attempt_2_publisher_process_exited_nonzero",
                                   "attempt_1_no_h264_stream_seen_through_rtsp",
                                   "attempt_2_no_h264_stream_seen_through_rtsp"})
                  else "other_local_failure")
        print("FAIL: isolated RTMP synthetic validation:", reason, file=sys.stderr)
        sys.exit(1)

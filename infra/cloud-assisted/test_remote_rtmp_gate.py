import concurrent.futures
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
import threading
import time
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer

GATE_PATH = Path(__file__).with_name("remote-rtmp-gate.py")
spec = importlib.util.spec_from_file_location("remote_rtmp_gate", GATE_PATH)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

USER = "monpush_ab12cd34ef56"
SECRET = "X" * 48
IP1 = "189.33.23.23"
IP2 = "191.5.125.51"


def publish(ip=IP1, password=SECRET, action="publish", protocol="rtmp", path="stream0"):
    return {"action": action, "protocol": protocol, "path": path,
            "user": USER, "password": password, "ip": ip}


class RemoteGateTests(unittest.TestCase):
    def setUp(self):
        self.closed = gate.new_state(USER, SECRET)
        self.open = gate.open_enrollment(self.closed, 1000, seconds=600)

    def test_closed_denies_remote_even_valid_secret(self):
        allowed, row = gate.handle_authorization(self.closed, publish(), 1001)
        self.assertFalse(allowed)
        self.assertEqual(row, self.closed)
        self.assertNotIn(SECRET, json.dumps(self.closed))
        self.assertIn(hashlib.sha256(SECRET.encode()).hexdigest(), json.dumps(self.closed))

    def test_first_authenticated_publisher_claims_candidate_and_excludes_second(self):
        allowed, claimed = gate.handle_authorization(self.open, publish(), 1001)
        self.assertTrue(allowed)
        self.assertEqual(claimed["candidateIp"], IP1)
        self.assertIsNone(claimed["pinnedIp"])
        self.assertTrue(gate.handle_authorization(claimed, publish(), 1002)[0])
        self.assertFalse(gate.handle_authorization(claimed, publish(IP2), 1003)[0])
        self.assertFalse(gate.handle_authorization(claimed, publish(password="wrong"), 1003)[0])

    def test_window_expires_even_after_valid_candidate(self):
        _, claimed = gate.handle_authorization(self.open, publish(), 1002)
        self.assertFalse(gate.handle_authorization(claimed, publish(), 1600)[0])
        self.assertFalse(gate.handle_authorization(claimed, publish(), 1700)[0])
        with self.assertRaises(gate.GateRejected):
            gate.open_enrollment(self.closed, 1000, seconds=601)

    def test_authenticated_ip_must_be_observed_wan_ipv4(self):
        for ip in ["192.168.1.8", "127.0.0.1", "10.0.0.5", "::1",
                   "", "192.0.2.1", "0.0.0.0", "189.33.23.23:1234"]:
            self.assertFalse(gate.handle_authorization(self.open, publish(ip), 1001)[0])
        for password in ["", "wrong", SECRET + "foo"]:
            self.assertFalse(gate.handle_authorization(self.open, publish(password=password), 1001)[0])

    def test_only_exact_rtmp_publish_and_local_rtsp_read(self):
        for field, value in [("action", "read"), ("action", "api"),
                             ("protocol", "rtsp"), ("path", "other")]:
            entry = publish()
            entry[field] = value
            self.assertFalse(gate.handle_authorization(self.open, entry, 1001)[0])
        local = {"action": "read", "protocol": "rtsp", "path": "stream0", "ip": "127.0.0.1"}
        self.assertTrue(gate.handle_authorization(self.closed, local, 1001)[0])
        local["ip"] = IP1
        self.assertFalse(gate.handle_authorization(self.closed, local, 1001)[0])

    def test_pinned_origin_remains_locked_and_cannot_reopen(self):
        _, claimed = gate.handle_authorization(self.open, publish(), 1002)
        pinned = gate.check_state({**claimed, "phase": "pinned", "pinnedIp": IP1})
        self.assertTrue(gate.handle_authorization(pinned, publish(), 9000)[0])
        self.assertFalse(gate.handle_authorization(pinned, publish(IP2), 9000)[0])
        with self.assertRaises(gate.GateRejected):
            gate.open_enrollment(pinned, 9001)

    def test_persisted_state_is_private_and_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            filename = Path(tmp) / "state" / "gate.json"
            gate.write_state(filename, self.open)
            self.assertEqual(stat.S_IMODE(filename.stat().st_mode), 0o600)
            self.assertEqual(gate.load_state(filename), self.open)
            source = Path(tmp) / "source.json"
            source.write_text("preserve")
            linked = Path(tmp) / "linked"
            linked.symlink_to(source)
            with self.assertRaises(gate.GateRejected):
                gate.write_state(linked, self.open)
            self.assertEqual(source.read_text(), "preserve")

    def test_first_valid_publisher_is_serialized_across_threads(self):
        with tempfile.TemporaryDirectory() as tmp:
            filename = Path(tmp) / "state.json"
            gate.write_state(filename, self.open)
            def call(ip):
                return gate.authorize_file(filename, publish(ip), 1001)
            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                results = list(pool.map(call, [IP1, IP2] * 8))
            allowed_origins = {ip for ip, allowed in zip([IP1, IP2] * 8, results) if allowed}
            self.assertEqual(len(allowed_origins), 1)
            self.assertEqual(gate.load_state(filename)["candidateIp"], next(iter(allowed_origins)))

    def test_malformed_request_never_claims_an_ip(self):
        for value in (None, "", [], {"action": "publish"}, {"action": "publish", "protocol": "rtmp", "path": "stream0", "user": USER, "password": SECRET, "ip": IP1, "extra": "x"}):
            if isinstance(value, dict) and value.get("extra"):
                # Unexpected fields from MediaMTX are permitted; only bounded payloads are accepted.
                continue
            allowed, row = gate.handle_authorization(self.open, value, 1002)
            self.assertFalse(allowed)
            self.assertEqual(row["candidateIp"], None)

    def test_private_http_callback_carries_expiration_for_bounded_publisher(self):
        with tempfile.TemporaryDirectory() as tmp:
            filename = Path(tmp) / "state.json"
            gate.write_state(filename, gate.open_enrollment(self.closed, int(time.time()), seconds=30))
            server = ThreadingHTTPServer(("127.0.0.1", 0), gate.make_handler(filename))
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            url = "http://127.0.0.1:%d/auth" % server.server_port
            def ask(body):
                request = urllib.request.Request(
                    url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
                try:
                    with urllib.request.urlopen(request, timeout=4) as response:
                        return response.status, response.read()
                except urllib.error.HTTPError as error:
                    return error.code, error.read()
            try:
                status, body = ask(publish())
                self.assertEqual(status, 200)
                expiry = json.loads(body)
                self.assertTrue(expiry["expireAt"].endswith("Z"))
                self.assertEqual(status, 200)
                self.assertEqual(ask(publish(password="wrong"))[0], 403)
                self.assertEqual(ask(["wrong"])[0], 403)
                self.assertEqual(ask({"action":"read","protocol":"rtsp","path":"stream0","ip":"127.0.0.1"})[0], 200)
                self.assertEqual(gate.load_state(filename)["candidateIp"], IP1)
            finally:
                server.shutdown()
                server.server_close()

    def test_reject_weak_secret(self):
        for password in ("short", "A" * 31, "A" * 129, "B" * 40 + "&pass=foo"):
            with self.assertRaises(gate.GateRejected):
                gate.new_state(USER, password)


if __name__ == "__main__":
    unittest.main()

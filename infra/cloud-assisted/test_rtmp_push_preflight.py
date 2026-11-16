"""Offline tests: never run MediaMTX, connect a camera, or open a TCP listener."""
import importlib.util
import os
from pathlib import Path
import stat
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("rtmp-push-preflight.py")
spec = importlib.util.spec_from_file_location("cloud_rtmp_push_preflight", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

USER = "monitoria_publisher"
SECRET = "A" * 40


class PushPreflightTests(unittest.TestCase):
    def test_loopback_only_and_hard_permissions(self):
        cfg = module.build_media_config(mode="loopback-test", publisher_user=USER, publisher_secret=SECRET)
        self.assertEqual(cfg["rtmpAddress"], "127.0.0.1:11935")
        self.assertEqual(cfg["rtspAddress"], "127.0.0.1:18554")
        self.assertEqual(cfg["rtmpEncryption"], "no")
        self.assertFalse(cfg["api"])
        self.assertFalse(cfg["hls"])
        self.assertEqual(cfg["paths"], {"stream0": {"source": "publisher", "overridePublisher": False}})
        self.assertEqual(cfg["authInternalUsers"][0]["ips"], ["127.0.0.1"])
        self.assertEqual(cfg["authInternalUsers"][0]["permissions"], [{"action": "publish", "path": "stream0"}])
        self.assertEqual(cfg["authInternalUsers"][1]["permissions"], [{"action": "read", "path": "stream0"}])

    def test_staged_public_requires_strict_rtmps_not_plain_rtmp(self):
        cfg = module.build_media_config(
            mode="staged-rtmps", publisher_user=USER, publisher_secret=SECRET,
            slot=3, certificate="/secure/cert.pem", private_key="/secure/key.pem",
        )
        self.assertEqual(cfg["rtmpEncryption"], "strict")
        self.assertEqual(cfg["rtmpsAddress"], "10.254.3.2:1937")
        self.assertEqual(cfg["rtspAddress"], "10.253.0.1:8554")
        self.assertEqual(cfg["authInternalUsers"][0]["permissions"], [{"action": "publish", "path": "stream0"}])
        self.assertEqual(cfg["paths"], {"stream0": {"source": "publisher", "overridePublisher": False}})
        self.assertEqual(cfg["authInternalUsers"][1]["ips"], ["127.0.0.1", "10.253.0.1"])
        self.assertFalse(any(
            user["user"] == "any" and any(perm["action"] == "publish" for perm in user["permissions"])
            for user in cfg["authInternalUsers"]
        ))

    def test_same_ideal_life_model_with_public_camera_source_ip(self):
        cfg = module.build_media_config(
            mode="staged-ip-allowlisted-rtmp",
            publisher_user=USER, publisher_secret=SECRET,
            slot=1, publisher_ip="191.5.125.51",
        )
        self.assertEqual(cfg["rtmpEncryption"], "no")
        self.assertEqual(cfg["rtmpAddress"], "10.254.1.2:1935")
        self.assertEqual(cfg["rtspAddress"], "10.253.0.1:8554")
        self.assertEqual(cfg["authInternalUsers"][0]["ips"], ["191.5.125.51"])
        self.assertEqual(cfg["authInternalUsers"][0]["permissions"], [{"action": "publish", "path": "stream0"}])
        self.assertEqual(cfg["paths"]["stream0"]["overridePublisher"], False)
        self.assertFalse(any(u["user"] == "any" and
            any(p["action"] == "publish" for p in u["permissions"])
            for u in cfg["authInternalUsers"]))

    def test_ip_allowlisted_mode_refuses_private_or_missing_origin(self):
        for source in ("", "192.168.1.8", "127.0.0.1", "0.0.0.0", "::1", "192.168.60.12", "not-an-ip"):
            with self.assertRaises(module.PushPreflightError):
                module.build_media_config(
                    mode="staged-ip-allowlisted-rtmp", publisher_user=USER,
                    publisher_secret=SECRET, slot=1, publisher_ip=source,
                )
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(
                mode="staged-ip-allowlisted-rtmp", publisher_user=USER,
                publisher_secret=SECRET, slot=1, publisher_ip="191.5.125.51",
                certificate="/cert.pem", private_key="/key.pem",
            )

    def test_remote_mode_never_accepts_an_anonymous_publisher(self):
        cfg = module.build_media_config(mode="staged-remote-enrollment",
            publisher_user=USER, publisher_secret=SECRET, slot=4)
        self.assertEqual(cfg["rtmpAddress"], "10.254.4.2:1935")
        self.assertEqual(cfg["authMethod"], "http")
        self.assertEqual(cfg["authHTTPAddress"], "http://127.0.0.1:18483/auth")
        self.assertNotIn("authInternalUsers", cfg)
        self.assertEqual(cfg["paths"]["stream0"]["overridePublisher"], False)
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(mode="staged-remote-enrollment",
                publisher_user=USER, publisher_secret=SECRET, slot=4,
                publisher_ip="191.5.125.51")
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(mode="staged-remote-enrollment",
                publisher_user=USER, publisher_secret=SECRET, slot=4,
                certificate="/cert", private_key="/key")

    def test_wrong_auth_or_missing_tls_is_rejected(self):
        for secret in ["short", "password:abc", "\n" + "A" * 40]:
            with self.assertRaises(module.PushPreflightError):
                module.build_media_config(mode="loopback-test", publisher_user=USER, publisher_secret=secret)
        for slot in [0, 201, True]:
            with self.assertRaises(module.PushPreflightError):
                module.build_media_config(mode="staged-rtmps", publisher_user=USER, publisher_secret=SECRET,
                    slot=slot, certificate="/cert", private_key="/key")
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(mode="staged-rtmps", publisher_user=USER, publisher_secret=SECRET,
                slot=2, certificate="", private_key="/key")
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(mode="staged-rtmps", publisher_user=USER, publisher_secret=SECRET,
                slot=2, certificate="/cert", private_key="/cert")
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(mode="external-plaintext", publisher_user=USER, publisher_secret=SECRET)

    def test_no_user_supplied_plain_public_listener(self):
        with self.assertRaises(module.PushPreflightError):
            module.build_media_config(mode="loopback-test", publisher_user=USER, publisher_secret=SECRET,
                slot=1)

    def test_staging_file_is_private_and_atomic(self):
        with tempfile.TemporaryDirectory() as d:
            target = Path(d) / "stage" / "relay.json"
            cfg = module.build_media_config(mode="loopback-test", publisher_user=USER, publisher_secret=SECRET)
            module.save_staged_config(target, cfg)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
            self.assertIn('"stream0"', target.read_text())
            self.assertEqual(len(list(target.parent.glob(".rtmp-*"))), 0)
            old = Path(d) / "secret"
            old.write_text("do not overwrite")
            link = Path(d) / "stage" / "linked.json"
            link.symlink_to(old)
            with self.assertRaises(module.PushPreflightError):
                module.save_staged_config(link, cfg)
            self.assertEqual(old.read_text(), "do not overwrite")


if __name__ == "__main__":
    unittest.main()

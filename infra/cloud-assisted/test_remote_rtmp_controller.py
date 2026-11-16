"""Offline tests of remote RTMP operator controller: no SSH, nft or ffprobe calls."""
import importlib.util
from pathlib import Path
import unittest

BASE = Path(__file__).parent
spec = importlib.util.spec_from_file_location("remote_rtmp_controller", BASE / "remote-rtmp-controller.py")
controller = importlib.util.module_from_spec(spec)
spec.loader.exec_module(controller)

def item(protocol="rtmp_push_remote", address="pending", slot=1, port=None):
    if port is None:
        port = 20000 + slot
    return {"installationId": "00000000-0000-4000-8000-000000000001",
            "organizationId": "00000000-0000-4000-8000-000000000011",
            "networkSlot": slot, "storageGiB": 4,
            "backend": [{"host": "monitoria.cam", "addresses": ["1.1.1.1"]}],
            "sources": [{"sourceId": "00000000-0000-4000-8000-000000000021",
                         "protocol": protocol, "address": address, "port": port}]}

class ControllerTests(unittest.TestCase):
    def test_tenant_scope_is_derived_not_user_supplied(self):
        row = item()
        spec = {"installations": [row]}
        self.assertIs(controller.find_remote(spec, row["installationId"]), row)
        self.assertEqual(controller.gate_user(row["installationId"]), "mg00000000000040008000000")
        with self.assertRaises(ValueError):
            controller.find_remote(spec, "00000000-0000-4000-8000-000000000099")
        with self.assertRaises(ValueError):
            controller.find_remote({"installations":[row,row]}, row["installationId"])

    def test_remote_source_rejects_lan_ip_and_wrong_protocol(self):
        for row in [item(address="192.168.1.8"), item(protocol="rtmp_push"),
                    item(slot=2, port=20001), item(address="8.8.8.8")]:
            with self.assertRaises(ValueError):
                controller.find_remote({"installations": [row]}, row["installationId"])

    def test_firewall_entries_are_exactly_scoped(self):
        row = item(slot=2)
        self.assertEqual(controller.nft_element(row), "10.254.2.2 . 1935 timeout 600s")
        self.assertEqual(controller.nft_element(row, "189.33.23.23"), "189.33.23.23 . 10.254.2.2 . 1935")
        self.assertEqual(controller.nft_command("remote_enroll",
                  "10.254.2.2 . 1935 timeout 600s", "add"),
            ["nft", "add", "element", "inet", "monitoria_cloud",
             "remote_enroll", "{ 10.254.2.2 . 1935 timeout 600s }"])
        for ip in ["127.0.0.1", "192.168.1.8", "::1"]:
            with self.assertRaises(ValueError):
                controller.nft_element(row, ip)
        with self.assertRaises(ValueError):
            controller.nft_command("remote_enroll", "10.254.2.2\nflush ruleset", "add")
        with self.assertRaises(ValueError):
            controller.nft_command("remote_allow_all", "10.254.2.2 . 1935", "add")

    def test_no_unapproved_direct_host_or_ssh_commands(self):
        src = (BASE / "remote-rtmp-controller.py").read_text()
        self.assertNotIn("ssh ", src)
        self.assertNotIn("StrictHostKeyChecking=no", src)
        self.assertNotIn("nft flush", src)
        self.assertNotIn("0.0.0.0/0", src)
        self.assertIn("firewall-approved", src)
        self.assertIn("host-secured", src)

if __name__ == "__main__":
    unittest.main()

import contextlib
import hashlib
import io
import json
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import preflight_vm as p

GIB = p.GIB
ID = "11111111-2222-4333-8444-555555555555"


def opts(*args):
    return p.options(list(args))


def inventory():
    return {"installations": [{"installationId": ID, "organizationId": ID,
                               "networkSlot": 23, "sources": [{"ingressPort": 21023}],
                               "extra": "must-never-appear"}]}


class Forecast(unittest.TestCase):
    def test_two_cameras_and_legacy_volume(self):
        for rate, size in [(512, 44), (1024, 62), (2048, 98)]:
            self.assertEqual(p.min_volume_gib([rate, rate]), size)
        fs = (1, 400 * GIB)
        out = p.forecast(opts("--volume-gib", "7"), fs, fs, fs)
        self.assertTrue(out["hostFits"])
        self.assertFalse(out["volumeFits"])
        self.assertEqual(out["closureFloorBytes"], 22 * GIB + 65536)
        self.assertEqual(out["archive30hBytes"], 27648000000)
        self.assertEqual(out["overlapBytes"], 921600000)
        self.assertTrue(out["assumedRates"])

    def test_max_rates_and_undersized_volume(self):
        fs = (1, 5000 * GIB)
        result = p.forecast(opts("--kbps", "100000", "100000", "--volume-gib", "3555"), fs, fs, fs)
        self.assertEqual(result["minimumVolumeGiB"], 3556)
        self.assertFalse(result["volumeFits"])

    def test_shared_disk_no_double_charging(self):
        a = opts("--kbps", "512", "512", "--other-growth-gib", "4")
        fs = (1, 72 * GIB)
        result = p.forecast(a, fs, fs, fs)
        self.assertTrue(result["hostFits"])
        group, = result["filesystems"]
        self.assertEqual(group["growthBytes"], 48 * GIB)
        self.assertEqual(group["reserveBytes"], 24 * GIB)
        self.assertEqual(group["remainingAboveReserveBytes"], 0)
        result = p.forecast(a, fs, fs, (1, 72 * GIB - 1))
        self.assertFalse(result["hostFits"])
        self.assertEqual(result["filesystems"][0]["shortfallBytes"], 1)

    def test_separate_disks_and_missing_measurements(self):
        a = opts()
        root = (1, 24 * GIB)
        host = (2, 20 * GIB)
        volume = (3, 82 * GIB)
        self.assertTrue(p.forecast(a, root, host, volume)["hostFits"])
        self.assertFalse(p.forecast(a, (1, 23 * GIB), host, volume)["hostFits"])
        self.assertFalse(p.forecast(a, root, host, (3, 81 * GIB))["hostFits"])
        self.assertIsNone(p.forecast(a, root, host, None)["hostFits"])


class LocalChecks(unittest.TestCase):
    def test_collisions(self):
        a = opts("--namespace-id", ID)
        self.assertEqual(p.inventory_free(inventory(), a), (False, False, False))
        self.assertEqual(p.inventory_free(inventory(), opts("--slot", "42", "--port", "21042")),
                         (True, True, None))
        invalid = inventory()
        invalid["installations"] *= 2
        self.assertIsNone(p.attempt(p.inventory_free, invalid, a))
        with patch.object(p, "command", side_effect=["policy drop; policy drop;", "tcp dport 21023 dnat"]):
            self.assertEqual(p.firewall(a.port), (True, False))
        with patch.object(Path, "read_text", return_value="header\n 0: 00000000:521F 00000000:0000 0A"):
            self.assertFalse(p.free_port(21023))

    def test_binary_identity_does_not_imply_closure(self):
        test_data = b"a" * (p.MIB - 1) + b"marker"
        # Use a temporary descriptor to exercise streaming across a block boundary.
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "agent"
            binary.write_bytes(test_data)
            binary.chmod(0o755)
            with patch.object(p, "regular", side_effect=lambda name: name.open("rb")):
                digest = hashlib.sha256(test_data).hexdigest()
                self.assertEqual(p.inspect_binary(binary, digest, [b"marker"]), (True, True))
                self.assertEqual(p.inspect_binary(binary, digest, [b"missing"]), (True, False))
                self.assertEqual(p.inspect_binary(binary, "wrong", [b"marker"]), (False, True))

    def test_no_network_no_sensitive_output(self):
        with patch.object(p, "command", return_value=None), patch.object(p, "metadata", return_value=inventory()), \
             patch.object(p, "inspect_binary", return_value=(True, False)), \
             patch.object(socket, "getaddrinfo", side_effect=AssertionError("unexpected DNS")), \
             patch.object(socket, "create_connection", side_effect=AssertionError("unexpected TLS")):
            report = p.diagnose(opts("--namespace-id", ID))
        self.assertFalse(report["ready"])
        self.assertIn("closureAndIpcMarkers", report["blocked"])
        self.assertIn("hostDropPolicies", report["unknown"])
        self.assertNotIn(ID, json.dumps(report))
        self.assertNotIn("must-never-appear", json.dumps(report))

    def test_invalid_cli_does_not_echo_input(self):
        for args in [("--port", "must-never-appear"), ("--gateway-host", "wrong-domain"),
                     ("--test-tls",), ("--kbps", "-1", "10"), ("--namespace-id", "invalid")]:
            output = io.StringIO()
            with contextlib.redirect_stderr(output), self.assertRaises(SystemExit):
                opts(*args)
            self.assertNotIn(args[-1], output.getvalue())

    def test_opt_in_tls_stays_on_local_numeric_address(self):
        local = "93.184.216.34"
        name = "pilot.monitoria.cam"
        interfaces = json.dumps([{"addr_info": [{"local": local}]}])
        records = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (local, 21023))]
        with patch.object(socket, "getaddrinfo", return_value=records) as dns, \
             patch.object(p, "command", return_value=interfaces), \
             patch.object(socket, "create_connection") as connect, \
             patch.object(p.ssl, "SSLContext") as ssl_context:
            self.assertEqual(p.network(opts("--gateway-host", name)), (True, None))
            connect.assert_not_called()
            self.assertEqual(p.network(opts("--gateway-host", name, "--test-tls")), (True, True))
            self.assertEqual(dns.call_count, 2)
            connect.assert_called_once_with((local, 21023), timeout=4)
            ctx = ssl_context.return_value
            ctx.load_default_certs.assert_called_once()
            ctx.wrap_socket.assert_called_once_with(connect.return_value.__enter__.return_value,
                                                   server_hostname=name)
            ctx.wrap_socket.return_value.__enter__.return_value.sendall.assert_not_called()

    def test_absent_permitted_data_is_inconclusive(self):
        with patch.object(p, "command", return_value=None), \
             patch.object(p, "metadata", side_effect=PermissionError("must-never-appear")), \
             patch.object(p, "disk", side_effect=PermissionError("must-never-appear")), \
             patch.object(p, "inspect_binary", side_effect=FileNotFoundError("must-never-appear")):
            report = p.diagnose(opts())
        self.assertTrue(report["storage"]["provisional"])
        self.assertIn("runtimeDigest", report["unknown"])
        self.assertIn("diskAfterReserves", report["unknown"])
        self.assertIn("slotInventory", report["unknown"])
        self.assertNotIn("must-never-appear", json.dumps(report))

    def test_no_tls_connection_to_other_destinations(self):
        with patch.object(socket, "getaddrinfo", return_value=[(0, 0, 0, "", ("127.0.0.1", 21023))]), \
             patch.object(p, "command", return_value="[]"), patch.object(socket, "create_connection") as connect:
            self.assertEqual(p.network(opts("--gateway-host", "pilot.monitoria.cam", "--test-tls")), (False, None))
            connect.assert_not_called()


if __name__ == "__main__":
    unittest.main()

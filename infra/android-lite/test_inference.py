import copy
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import inference as i
from test_lite_provisioning import row


def example():
    installation = row(8, "lite")
    installation["agentRuntime"] = i.RUNTIME
    host = "b" * 32 + ".r2.cloudflarestorage.com"
    installation["backend"].append({"host": host, "addresses": ["8.8.4.4"]})
    installation["liteVisit"] = {
        "kbps": [1024, 512],
        "checkout": "11111111-0000-4000-8000-000000000001",
        "entrance": "11111111-0000-4000-8000-000000000002",
    }
    installation["storageGiB"] = 31
    return {"installation": installation, "wanInterface": "ens3", "r2Host": host,
            "liteInstallationId": "11111111-0000-4000-8000-000000000003",
            "siteId": "11111111-0000-4000-8000-000000000004",
            "agentId": "11111111-0000-4000-8000-000000000005", "r2Bucket": "example-archive"}


class Inference(unittest.TestCase):
    def test_storage_and_admission(self):
        params = dict(kbps=[1024, 512], free=100*i.GIB, growth=35*i.GIB, extra=4*i.GIB,
                      memory=7*i.GIB, cpus=8, loads=[5.60, 4, 3], stolen=.03)
        report = i.forecast(**params)
        self.assertTrue(all(report["checks"].values()))
        self.assertEqual(report["minimumVolumeGiB"], 31)
        self.assertEqual(report["rootMarginBytes"], 6*i.GIB)
        self.assertGreater(i.cloud.lite_visit_size(params["kbps"]), 31)
        for change, gate in [({"memory": 2*i.GIB}, "ram"), ({"stolen": .15}, "steal"),
                             ({"free": 94*i.GIB-1}, "disk"), ({"size": 30}, "minimumVolume"),
                             ({"loads": [1, 2, 5.61]}, "load"), ({"growth": None}, "disk"),
                             ({"extra": None}, "disk"), ({"stolen": None}, "steal")]:
            self.assertFalse(i.forecast(**{**params, **change})["checks"][gate])

    def test_sparse_image_accounting(self):
        with tempfile.TemporaryDirectory() as tmp:
            first = Path(tmp) / "sparse"
            second = Path(tmp) / "linked"
            first.touch()
            with first.open("wb") as f:
                f.truncate(i.GIB)
            second.hardlink_to(first)
            entries = [Path(tmp) / k for k in ("1", "2")]
            for entry, file in zip(entries, [first, second]):
                entry.write_text(str(file) + "\n")
            st = first.stat()
            self.assertEqual(i.sparse_growth(st.st_dev, entries), (1, i.GIB - st.st_blocks * 512))
            self.assertEqual(i.sparse_growth(st.st_dev+1, entries), (0, 0))
            second.unlink()
            with self.assertRaises(OSError):
                i.sparse_growth(st.st_dev, entries)

    def test_stolen_time(self):
        with patch.object(i.time, "sleep"), patch.object(i, "counters", side_effect=[(20,3), (120,18)]):
            self.assertEqual(i.steal(), .15)

    def test_same_input_ineligible_for_cloud(self):
        profile = example()
        spec = i.validate(profile)
        with self.assertRaises(ValueError):
            i.cloud.validate(spec)
        for changes in ({"wanInterface": "mch8"}, {"r2Host": "x.invalid"},
                        {"wanInterface": "eth0; echo"}, {"password": "rejected"}):
            with self.assertRaises(ValueError):
                i.templates({**profile, **changes})
        for changes in ({"storageGiB": 30}, {"liteVisit": {"kbps": [1, 2]}},
                        {"backend": profile["installation"]["backend"][:1]},
                        {"agentRuntime": "cloud-link-782dd740"}, {"agentRuntime":i.cloud.LITE_RUNTIME}):
            with self.assertRaises(ValueError):
                i.templates({**profile, "installation": {**profile["installation"], **changes}})
        private = copy.deepcopy(profile)
        private["installation"]["backend"][1]["addresses"] = ["127.0.0.1"]
        with self.assertRaises(ValueError):
            i.templates(private)

    def test_render_isolated(self):
        profile = example()
        files = i.templates(profile)
        name = profile["installation"]["installationId"]
        self.assertTrue(all(name in k or name.replace("-", "\\x2d") in k for k in files))
        self.assertFalse(any(k.endswith(("inventory.json", "approval.json", "archive.json",
                                         "gateway.json", "network.nft", ".timer")) for k in files))
        network = files[i.SYSTEM + f"monitoria-cloud-network-{name}.service"][0]
        self.assertNotIn("monitoria-cloud-firewall.service", network)
        self.assertIn(f"inference.py admit {name}", network)
        backup = files[i.SYSTEM + f"monitoria-lite-archive-{name}.service"][0]
        self.assertIn(f"ExecStart={i.NODE} {i.TOOLS}/archive.mjs run {name}", backup)
        agent = files[i.SYSTEM + f"monitoria-cloud-agent-{name}.service"][0]
        self.assertIn(f"ExecStartPre={i.NODE} {i.AGENT} self-test", agent)
        self.assertIn(f"ExecStart={i.NODE} {i.AGENT} service", agent)
        self.assertIn("MONITORIA_RUBI_CLOSURE_CAMERA_IDS=", agent)
        self.assertIn("MONITORIA_ORDINARY_PROFILE_SYNC=1", agent)
        self.assertIn("UnsetEnvironment=NODE_OPTIONS NODE_PATH", agent)
        self.assertNotIn(i.cloud.LITE_RUNTIME, agent)
        self.assertNotIn("/usr/bin/node", agent + backup)
        self.assertEqual(profile["installation"]["agentRuntime"], i.RUNTIME)
        self.assertIn("BindReadOnlyPaths=/var/lib/monitoria-cloud/", backup)
        self.assertIn("IPAddressDeny=any", backup)
        self.assertIn("IPAddressAllow=8.8.4.4", backup)
        self.assertNotIn("gateway.json", backup)
        gateway = files[i.SYSTEM + f"monitoria-lite@{name}.service"][0]
        self.assertNotIn("archive.json", gateway)
        self.assertIn("--check 10.254.8.2 21008", gateway)
        network_review = json.dumps(i.fragments(profile))
        self.assertNotIn("flush", network_review)
        self.assertNotIn("8554", network_review)
        self.assertIn("10.254.8.2:21008", network_review)
        with tempfile.TemporaryDirectory() as work:
            out = Path(work) / "new"
            i.render(profile, out)
            self.assertEqual((out.stat().st_mode & 0o777), 0o700)
            with self.assertRaises(FileExistsError):
                i.render(profile, out)

    def test_lease_scope(self):
        p = example()
        r = p["installation"]
        key = p["liteInstallationId"]
        pair = i.cloud.lite_pair(r["liteVisit"])
        now = i.time.time_ns() // 1000000
        lease = dict(enabled=True, fromMs=now-1000, untilMs=now+60000, agentId=p["agentId"],
                     installationId=key, siteId=p["siteId"], organizationId=r["organizationId"],
                     namespaceId=r["installationId"], cameras={"CAIXA":pair[0], "GERAL":pair[1]},
                     kbps=r["liteVisit"]["kbps"], r2=dict(accountId="b"*32, bucket=p["r2Bucket"],
                         accessKeyId="x"*16, secretAccessKey="y"*16))
        self.assertTrue(i.archive_matches(p, key, lease))
        self.assertFalse(i.archive_matches(p, p["agentId"], lease))
        for change in ({"agentId":key}, {"enabled":False}, {"siteId":key}, {"kbps":[512,512]},
                       {"cameras":{"CAIXA":pair[1],"GERAL":pair[0]}}, {"untilMs":now},
                       {"r2":{**lease["r2"], "secretAccessKey":"short"}}):
            self.assertFalse(i.archive_matches(p, key, {**lease, **change}))

    def test_archive_credential_rejects_large_duplicated_and_linked_inputs(self):
        with tempfile.TemporaryDirectory() as work, patch.object(
                i.p, "regular", side_effect=lambda path, _: path.open("rb")):
            path = Path(work) / "test.json"
            path.write_bytes(b"{}" + b" " * 8190)
            self.assertEqual(i.read_archive(path), {})
            for data in (b"{}" + b" " * 8191, b'{"a":1,"a":2}'):
                path.write_bytes(data)
                with self.assertRaises(ValueError):
                    i.read_archive(path)
            path.write_bytes(b"{}")
            (Path(work) / "another").hardlink_to(path)
            with self.assertRaises(ValueError):
                i.read_archive(path)

    def test_untrusted_node_never_runs(self):
        digest = hashlib.sha256(b"node fixture").hexdigest()
        with patch.object(i, "private_node_present", return_value=True), \
                patch.object(i.p, "regular", side_effect=lambda *_: io.BytesIO(b"node fixture")), \
                patch.object(i.p, "command") as run:
            self.assertFalse(i.node_ok("a"*64))
            self.assertFalse(i.node_ok(None))
            run.assert_not_called()
            for value,expected in [("v22.12.0",False), ("v22.13.0",True),
                                   ("v24.1.2",True), ("v24.1.2-rc",False), (None,False)]:
                run.return_value=value
                self.assertEqual(i.node_ok(digest),expected)
                run.assert_called_with(str(i.NODE),"--version")

    def test_no_old_or_modified_agent(self):
        self.assertFalse(i.agent_ok(i.cloud.LITE_RUNTIME))
        with patch.object(i, "trusted_path"), patch.object(
                i.p, "regular", side_effect=lambda *_: io.BytesIO(
                    b"MONITORIA_RUBI_CLOSURE_CAMERA_IDS .rubi-closure-v1 camera.set-rtsp MONITORIA_ORDINARY_PROFILE_SYNC")):
            self.assertFalse(i.agent_ok(i.RUNTIME))

    def test_review_bound_to_profile_and_host(self):
        profile = example()
        approval = dict(networkIsolated=True, r2Restored30h=True, spoolRecoveryTested=True,
                        journalContinuityVerified=True, nodeSha256="a"*64,
                        pairAuthorized=True, clockVerified=True, peakApproved=True, otherGrowthGiB=3,
                        host="example.test", archiveSha256=hashlib.sha256(b"fixture").hexdigest(),
                        profileSha256=hashlib.sha256(i.canonical(profile).encode()).hexdigest())
        with patch.object(i.socket, "gethostname", return_value="example.test"), \
                patch.object(i.p, "metadata", return_value=approval), \
                patch.object(i, "trusted_path"), patch.object(i, "agent_ok", return_value=True) as agent, \
                patch.object(i, "node_ok", return_value=True) as node, \
                patch.object(i.p, "regular", side_effect=lambda *_: io.BytesIO(b"fixture")):
            self.assertEqual(i.reviewed(profile), 3*i.GIB)
            agent.assert_called_once_with(i.RUNTIME)
            node.assert_called_once_with(approval["nodeSha256"])
            agent.return_value = False
            with self.assertRaises(ValueError):
                i.reviewed(profile)
            agent.return_value = True
            with self.assertRaises(ValueError):
                i.reviewed({**profile, "wanInterface": "ens7"})
            approval["spoolRecoveryTested"] = False
            with self.assertRaises(ValueError):
                i.reviewed(profile)

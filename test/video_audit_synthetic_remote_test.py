import base64
import json
import os
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.request import ProxyHandler, build_opener
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from video_audit_client import NoRedirect
from video_audit_synthetic_remote import Broker, workflow
from video_audit_synthetic_service import Handler, SyntheticState, endpoint, LAB_HOST, MAX_DB_BYTES


class DurableSyntheticTest(unittest.TestCase):
    def test_workers_share_synthetic_tokens_and_checkpoint_after_issuer_restart(self):
        with tempfile.TemporaryDirectory() as remote, tempfile.TemporaryDirectory() as tasks:
            run = str(uuid4())
            key = os.urandom(32)
            settings = dict(run_id=run, organization_id=str(uuid4()), principal_id=str(uuid4()),
                            client_id="audit-test-monitoria-cloud", client_secret=secrets.token_urlsafe(32),
                            broker_token=secrets.token_urlsafe(32), vault_key=base64.b64encode(key).decode(),
                            approved_host="127.0.0.1")
            expires = int(time.time()+600)
            port = 0

            def start():
                nonlocal port
                server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
                port = server.server_port
                settings["origin"] = f"http://127.0.0.1:{port}"
                base = endpoint(settings["origin"], run, approved_host=settings["approved_host"], local=True)
                settings["broker_url"] = base
                try:
                    server.state = SyntheticState(remote, base, settings["client_id"], settings["client_secret"],
                                                  settings["broker_token"], expires=expires,
                                                  organization_id=settings["organization_id"],
                                                  principal_id=settings["principal_id"], first_access_ttl=3, access_ttl=300)
                except BaseException:
                    server.server_close()
                    raise
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                return server, thread

            def stop(server, thread):
                server.shutdown()
                server.server_close()
                thread.join()

            def run_worker(phase, name=None, *, required=True):
                root = Path(tasks) / (name or phase)
                result = subprocess.run([sys.executable, __file__, phase, str(root)],
                                        input=json.dumps(settings), capture_output=True, text=True, timeout=12)
                if required:
                    self.assertEqual(result.returncode, 0, "synthetic worker failed")
                if result.returncode != 0:
                    return None
                return json.loads(result.stdout)

            server, thread = start()
            try:
                self.assertEqual(run_worker("check"), dict(phase="check", broker_authenticated=True))
                self.assertIsNone(run_worker("A-interrupted", required=False))
                first = run_worker("A")
                self.assertTrue(first["checkpoint_saved"])
                self.assertIsNone(run_worker("C", "premature", required=False))
            finally:
                stop(server, thread)
            time.sleep(max(0, first["source_expiry"] - time.time() + 1.1))

            server, thread = start()
            try:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    attempts = [pool.submit(run_worker, "B", name, required=False) for name in ("B1", "B2")]
                    successes = [value for f in attempts if (value := f.result()) is not None]
                self.assertEqual(successes, [
                    dict(phase="B", restored_note=True, rotated=True, synthetic=True, media_bytes=0),
                ])
                self.assertEqual(run_worker("C"),
                                 dict(phase="C", restored_note=True, rotated=False, synthetic=True, media_bytes=0))
                self.assertFalse(list(Path(tasks).rglob("*.mp4")))
                opener = build_opener(ProxyHandler({}), NoRedirect)
                scope = [settings[k] for k in ("organization_id", "principal_id", "run_id")]
                broker = Broker(settings["broker_url"], settings["broker_token"], key, scope, opener)
                rev, state = broker.load("head")
                with self.assertRaisesRegex(RuntimeError, "synthetic_state_conflict"):
                    broker.commit("head", rev-1, state)
                with self.assertRaisesRegex(RuntimeError, "synthetic_broker_unavailable"):
                    Broker(settings["broker_url"], "wrong-credential", key, scope, opener).load("head")
                with self.assertRaisesRegex(RuntimeError, "synthetic_broker_unavailable"):
                    Broker(settings["broker_url"], settings["broker_token"], key,
                           [str(uuid4()), *scope[1:]], opener).load("head")
                data = (Path(remote) / "synthetic.sqlite").read_bytes()
                for marker in (key, settings["client_secret"].encode(),
                               settings["broker_token"].encode(), b"Fixture sint", b"refresh_token", b"access_token"):
                    self.assertFalse(marker in data, "plaintext present in synthetic state")
                with sqlite3.connect(Path(remote) / "synthetic.sqlite") as con:
                    self.assertEqual(con.execute("select count(*) from used_refresh").fetchone()[0], 1)
                    self.assertEqual(con.execute("select version from state where name='vault'").fetchone()[0], 3)
                with server.state.db() as con:
                    page_size, = con.execute("PRAGMA page_size").fetchone()
                    limit, = con.execute("PRAGMA max_page_count").fetchone()
                    self.assertEqual(page_size*limit, MAX_DB_BYTES)
            finally:
                stop(server, thread)
            with self.assertRaisesRegex(ValueError, "isolated_origin_required"):
                endpoint("https://monitoria.cam", run, approved_host="monitoria.cam")
            with self.assertRaisesRegex(ValueError, "isolated_origin_required"):
                endpoint("https://monitoria.cam.", run, approved_host="monitoria.cam.")
            with self.assertRaisesRegex(ValueError, "isolated_origin_required"):
                endpoint("https://www.monitoria.cam", run, approved_host="www.monitoria.cam")
            self.assertEqual(endpoint(f"https://{LAB_HOST}", run, approved_host=LAB_HOST),
                             f"https://{LAB_HOST}/audit-synthetic/{run}")
            with self.assertRaisesRegex(ValueError, "isolated_origin_required"):
                endpoint("https://another.example", run, approved_host="approved.example")
            with self.assertRaisesRegex(ValueError, "isolated_origin_required"):
                endpoint(settings["origin"], run, approved_host=settings["approved_host"])


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("check", "A", "B", "C", "A-interrupted"):
        phase, settings, root = sys.argv[1], json.load(sys.stdin), Path(sys.argv[2])
        if phase == "A-interrupted":
            commit = Broker.commit

            def stop_before_head(self, name, revision, value):
                if name == "head":
                    sys.exit(13)
                commit(self, name, revision, value)

            with patch.object(Broker, "commit", stop_before_head):
                workflow("A", settings, root, local=True)
        else:
            print(json.dumps(workflow(phase, settings, root, local=True)))
    else:
        unittest.main()

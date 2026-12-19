import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

import video_audit_review_test as fixture
from video_audit_checkpoint import AuditCheckpoint
from video_audit_review import Review


class IsolatedObjectStore:
    """Shared synthetic blob store. Review workers have separate work directories."""

    def __init__(self, base):
        self.base = Path(base)
        self.reads = 0

    def put_immutable(self, name, body):
        self.base.mkdir(mode=0o700, exist_ok=True)
        file = self.base / name.replace("/", "-")
        with file.open("xb") as target:
            target.write(body)

    def get(self, name, *, max_bytes):
        self.reads += 1
        with (self.base / name.replace("/", "-")).open("rb") as stream:
            return stream.read(max_bytes+1)


def make_checkpoint(input_, review, *, allow=True):
    return AuditCheckpoint(review, bytes.fromhex(input_["key"]),
                           organization=input_["org"], principal=input_["principal"],
                           require_access=lambda scope: allow)


def second_worker():
    inputs = json.load(sys.stdin)
    store = IsolatedObjectStore(inputs["store"])
    review = Review(inputs["root"], inputs["audit"], "codex", inputs["manifest"])
    checkpoint = make_checkpoint(inputs, review)
    first = checkpoint.restore(store, inputs["head"])
    second = checkpoint.restore(store, inputs["head"])
    original_calls = []

    def api(tool, args):
        original_calls.append(args["action"])
        if args["action"] == "reuse":
            return {"files": [dict(file_id=args["file_id"], reused=True, sha256=args["cached_sha256"])]}
        if args["action"] == "visual":
            return {"files": [dict(file_id=args["file_id"], visual_recorded=True)]}
        raise AssertionError("unexpected_original_transfer")

    for case, file_id in inputs["items"]:
        if not review.resume_visual(case, file_id, api, None):
            raise AssertionError("missing_checkpoint")

    new_head = checkpoint.save(store, previous=inputs["head"])
    print(json.dumps(dict(first=first, second=second, calls=original_calls,
                          reviewed=review.report()["totais"]["arquivos_revisados"],
                          new_head=new_head)))


class CheckpointTests(unittest.TestCase):
    def test_restores_committed_and_interrupted_notes_without_original_download(self):
        # Reuse the deterministic 4s MP4 and valid manifest from visual-review coverage.
        fixture.VisualReview.setUpClass()
        first = fixture.VisualReview()
        self.addCleanup(fixture.VisualReview.tearDownClass)
        self.addCleanup(first.doCleanups)
        first.setUp()
        video = first.seed_cache()
        case = first.keys[0]
        committed, interrupted = [i["file_id"] for i in first.review.groups[case]]
        first.review.save_visual(case, committed, video, first.note("esquerda", 3000), first.api)
        first.denied = True
        with self.assertRaisesRegex(RuntimeError, "lost_connection"):
            first.review.save_visual(case, interrupted, video, first.note("esquerda", 1000), first.api)

        with tempfile.TemporaryDirectory() as temp, tempfile.TemporaryDirectory() as new_workspace:
            key, principal = os.urandom(32).hex(), str(uuid4())
            params = dict(root=new_workspace, audit=first.audit, manifest=first.manifest,
                          key=key, principal=principal, org=first.scope["organization_id"],
                          items=[[case, committed], [case, interrupted]], store=temp)
            checkpoint = make_checkpoint(params, first.review)
            store = IsolatedObjectStore(temp)
            head = checkpoint.save(store)
            params["head"] = head
            self.assertEqual(len(list(Path(temp).iterdir())), 2)  # Equal-content clips share one object.
            wrong_scope = make_checkpoint(dict(params, principal=str(uuid4())), first.review)
            with self.assertRaises(FileNotFoundError):
                wrong_scope.restore(store, head)
            with self.assertRaisesRegex(ValueError, "immutable_checkpoint"):
                wrong_scope.save(store)
            denied = make_checkpoint(params, first.review, allow=False)
            before_reads = store.reads
            with self.assertRaisesRegex(PermissionError, "checkpoint_access_denied"):
                denied.restore(store, head)
            self.assertEqual(before_reads, store.reads)
            wrong_key = make_checkpoint(dict(params, key=os.urandom(32).hex()), first.review)
            with self.assertRaisesRegex(PermissionError, "checkpoint_authentication_failed"):
                wrong_key.restore(store, head)
            self.assertEqual(list(Path(new_workspace).iterdir()), [])
            result = subprocess.run([sys.executable, __file__, "restore"], input=json.dumps(params),
                                    text=True, capture_output=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            result = json.loads(result.stdout)
            self.assertEqual(result["first"]["fetched_media_bytes"], video.stat().st_size)
            self.assertEqual(result["second"]["fetched_media_bytes"], 0)
            self.assertEqual(result["calls"], ["reuse", "visual"])
            self.assertEqual(result["reviewed"], 2)
            self.assertNotEqual(result["new_head"], head)
            self.assertEqual(len(list(Path(temp).iterdir())), 3)  # No duplicate upload for the restored video.
            for obj in Path(temp).iterdir():
                self.assertNotIn(b"Pacote", obj.read_bytes())
                self.assertNotIn(video.read_bytes(), obj.read_bytes())


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "restore":
        second_worker()
    else:
        unittest.main()

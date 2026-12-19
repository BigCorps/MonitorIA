import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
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

    def put_expiring(self, name, body, *, approval_id, expires_at):
        if approval_id != "synthetic-retention":
            raise PermissionError("wrong_approval")
        self.put_immutable(name, body)
        (self.base / (name.replace("/", "-")+".ttl")).write_text(expires_at)

    def get(self, name, *, max_bytes):
        self.reads += 1
        path = self.base / name.replace("/", "-")
        ttl = path.with_suffix(".ttl")
        if ttl.exists() and datetime.fromisoformat(ttl.read_text()) <= datetime.now(timezone.utc):
            raise FileNotFoundError("synthetic_media_expired")
        with path.open("rb") as stream:
            return stream.read(max_bytes+1)


def make_checkpoint(input_, review, *, allow=True, allow_media=True, clock=None):
    return AuditCheckpoint(review, bytes.fromhex(input_["key"]),
                           organization=input_["org"], principal=input_["principal"],
                           require_access=lambda scope: allow,
                           authorize_media=lambda scope, grant, action: allow_media
                           and grant["approval_id"] == "synthetic-retention",
                           clock=clock)


def second_worker():
    inputs = json.load(sys.stdin)
    store = IsolatedObjectStore(inputs["store"])
    review = Review(inputs["root"], inputs["audit"], "codex", inputs["manifest"])
    checkpoint = make_checkpoint(inputs, review)
    default = checkpoint.restore(store, inputs["head"])
    first = checkpoint.restore(store, inputs["head"], include_media=True)
    second = checkpoint.restore(store, inputs["head"], include_media=True)
    if default["fetched_media_bytes"] != 0:
        raise AssertionError("media_restored_without_opt_in")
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
            base = checkpoint.save(store)
            self.assertEqual(len(list(Path(temp).iterdir())), 1)  # Notes only.
            expiry = datetime.now(timezone.utc)+timedelta(minutes=5)
            media = dict(file_id=interrupted, approval_id="synthetic-retention",
                         reason="Anotação interrompida antes da confirmação", expires_at=expiry.isoformat())
            denied_media = make_checkpoint(params, first.review, allow_media=False)
            with self.assertRaisesRegex(PermissionError, "media_retention_not_authorized"):
                denied_media.save(store, previous=base, interrupted_media=[media])
            with self.assertRaisesRegex(PermissionError, "media_retention_not_eligible"):
                checkpoint.save(store, previous=base, interrupted_media=[dict(media, file_id=committed)])
            other = first.review.groups[first.keys[1]][0]["file_id"]
            with self.assertRaisesRegex(ValueError, "duplicate_media_request"):
                checkpoint.save(store, previous=base, interrupted_media=[media, dict(media, file_id=other)])
            self.assertEqual(len(list(Path(temp).iterdir())), 1)
            head = checkpoint.save(store, previous=base, interrupted_media=[media])
            params["head"] = head
            self.assertEqual(len(list(Path(temp).iterdir())), 4)  # Two indexes, one media and one TTL.
            rejected_root = Path(new_workspace) / "expired-probe"
            expired_review = Review(rejected_root, first.audit, "codex", first.manifest)
            expired = make_checkpoint(params, expired_review, clock=lambda: expiry)
            count = store.reads
            self.assertEqual(expired.restore(store, head, include_media=True)["fetched_media_bytes"], 0)
            self.assertEqual(store.reads - count, 1)
            self.assertFalse(list(rejected_root.rglob("*.mp4")))
            clock = [expiry-timedelta(seconds=1)]
            expires_during_transfer = make_checkpoint(params, expired_review, clock=lambda: clock[0])
            get = store.get

            def late_receive(*args, **kwargs):
                content = get(*args, **kwargs)
                if kwargs["max_bytes"] == video.stat().st_size+28:
                    clock[0] = expiry
                return content

            with patch.object(store, "get", late_receive):
                with self.assertRaisesRegex(PermissionError, "media_retention_not_eligible"):
                    expires_during_transfer.restore(store, head, include_media=True)
            self.assertFalse(list(rejected_root.rglob("*.mp4")))
            with self.assertRaisesRegex(PermissionError, "media_retention_not_authorized"):
                denied_media.restore(store, head, include_media=True)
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
            self.assertEqual([p.name for p in Path(new_workspace).iterdir()], ["expired-probe"])
            result = subprocess.run([sys.executable, __file__, "restore"], input=json.dumps(params),
                                    text=True, capture_output=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            result = json.loads(result.stdout)
            self.assertEqual(result["first"]["fetched_media_bytes"], video.stat().st_size)
            self.assertEqual(result["second"]["fetched_media_bytes"], 0)
            self.assertEqual(result["calls"], ["reuse", "visual"])
            self.assertEqual(result["reviewed"], 2)
            self.assertNotEqual(result["new_head"], head)
            self.assertEqual(len(list(Path(temp).iterdir())), 5)  # Confirmation creates only a new index.
            latest = checkpoint._index(store, result["new_head"])
            self.assertEqual(latest["videos"], {})
            self.assertEqual(len(list(Path(temp).glob("*.ttl"))), 1)
            restored_review = Review(new_workspace, first.audit, "codex", first.manifest)
            local_video, _ = make_checkpoint(params, restored_review).videos[next(iter(checkpoint.videos))]
            local_video.unlink()  # Synthetic cache removal after successful review.
            count = store.reads
            resumed = make_checkpoint(params, restored_review).restore(store, head, include_media=True)
            self.assertEqual(resumed["fetched_media_bytes"], 0)
            self.assertEqual(store.reads - count, 1)
            self.assertFalse(local_video.exists())
            for obj in Path(temp).iterdir():
                self.assertNotIn(b"Pacote", obj.read_bytes())
                self.assertNotIn(video.read_bytes(), obj.read_bytes())


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "restore":
        second_worker()
    else:
        unittest.main()

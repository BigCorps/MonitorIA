"""Transport-neutral encrypted checkpoints for an authorized audit run."""
import fcntl
import hashlib
import json
import os
import re
import tempfile
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from video_audit_client import _sync, durable_json
from video_audit_manifest import SCOPE, fingerprint
from video_audit_review import private_dir, verify_video

DOCUMENTS = ("independent.json", "original.json", "fiscal.json", "comparison.json", "unavailable.json")
READING_SUFFIXES = (".draft.json", ".visual.json")
MAX_MEDIA = 128 * 1024 * 1024
MAX_NOTES = 8 * 1024 * 1024


class AuditCheckpoint:
    """A checkpoint head refers only to validated notes and full MP4s from the pinned run.

    The caller supplies a private object store and publishes the returned checkpoint ID
    with a compare-and-swap operation. The store never receives a key or OAuth state.
    """

    def __init__(self, review, key, *, organization, principal, require_access):
        if not isinstance(key, bytes) or len(key) != 32:
            raise ValueError("checkpoint_key_required")
        org = str(UUID(organization))
        if not callable(require_access):
            raise ValueError("checkpoint_access_callback_required")
        self.require_access = require_access
        self.scope = dict(organization_id=org, principal_id=str(UUID(principal)),
                          audit_id=review.audit_id, agent=review.agent)
        self.review = review
        self.cipher = AESGCM(key)
        self.index = review._read(review.ledger / "run.json")
        self.notes = {}
        self.videos = {}
        for group, items in review.groups.items():
            for name in DOCUMENTS:
                self.notes[f"{group}/{name}"] = review.ledger / group / name
            for item in items:
                if item["organization_id"] != org:
                    raise PermissionError("checkpoint_requires_one_organization")
                for suffix in READING_SUFFIXES:
                    name = item["file_id"] + suffix
                    self.notes[f"{group}/{name}"] = review.ledger / group / name
                folder = review.run.joinpath(*(item[k] for k in SCOPE))
                path = folder / (item["sha256"] + ".mp4")
                alias = "/".join([*(item[k] for k in SCOPE), item["sha256"]])
                self.videos[alias] = (path, item)
        self.binding = json.dumps([
            "monitoria-checkpoint-v1", org, str(UUID(principal)), review.agent, review.audit_id,
            fingerprint(self.index),
        ], separators=(",", ":")).encode()
        self.prefix = hashlib.sha256(self.binding).hexdigest()

    def _authorize(self):
        # The broker must bind the current authorization to this exact audit.
        if self.require_access(dict(self.scope)) is not True:
            raise PermissionError("checkpoint_access_denied")

    def _bind_local_run(self):
        self.review._save(self.review.ledger / "checkpoint-owner.json", self.scope)

    def _aad(self, label):
        return self.binding + b"\x00" + label.encode()

    def _put(self, store, label, body):
        nonce = os.urandom(12)
        sealed = nonce + self.cipher.encrypt(nonce, body, self._aad(label))
        digest = hashlib.sha256(sealed).hexdigest()
        store.put_immutable(self.prefix + "/" + digest, sealed)
        return digest

    def _get(self, store, label, digest, limit):
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("invalid_checkpoint_id")
        # The adapter must bound reads before allocating the response.
        sealed = store.get(self.prefix + "/" + digest, max_bytes=limit+28)
        if not 28 <= len(sealed) <= limit+28 or hashlib.sha256(sealed).hexdigest() != digest:
            raise ValueError("invalid_checkpoint_object")
        try:
            return self.cipher.decrypt(sealed[:12], sealed[12:], self._aad(label))
        except InvalidTag:
            raise PermissionError("checkpoint_authentication_failed") from None

    def _index(self, store, head):
        if head is None:
            return dict(notes={}, videos={})
        data = json.loads(self._get(store, "index", head, MAX_NOTES))
        if (set(data) != {"notes", "videos"} or not set(data["notes"]) <= self.notes.keys()
                or not set(data["videos"]) <= self.videos.keys()):
            raise ValueError("invalid_checkpoint_contents")
        return data

    def save(self, store, *, previous=None, include_media=True):
        """Upload immutable objects and return a new head. The caller commits the head."""
        self._authorize()
        old = self._index(store, previous)
        next_index = dict(notes=old["notes"].copy(), videos=old["videos"].copy())
        with self.review._locked():
            self._bind_local_run()
            for label, value in old["notes"].items():
                if self.review._read(self.notes[label]) != value:
                    raise ValueError("restore_checkpoint_before_save")
            for label, path in self.notes.items():
                value = self.review._read(path)
                if value is not None:
                    # Only the review journals are selected. OAuth storage is separate.
                    if label in old["notes"] and old["notes"][label] != value:
                        raise ValueError("conflicting_checkpoint_note")
                    next_index["notes"][label] = value
            if include_media:
                for label, (path, item) in self.videos.items():
                    if label in next_index["videos"] or not path.exists():
                        continue
                    if item["bytes"] > MAX_MEDIA:
                        raise ValueError("checkpoint_media_too_large")
                    verified = verify_video(path, item).read_bytes()
                    if len(verified) != item["bytes"] or hashlib.sha256(verified).hexdigest() != item["sha256"]:
                        raise ValueError("evidence_changed")
                    next_index["videos"][label] = self._put(store, "video:"+label, verified)
            if next_index == old and previous is not None:
                return previous
            payload = json.dumps(next_index, separators=(",", ":"), ensure_ascii=False).encode()
            if len(payload) > MAX_NOTES:
                raise ValueError("checkpoint_notes_too_large")
            return self._put(store, "index", payload)

    def restore(self, store, head, *, include_media=True):
        """Restore only manifest-bound paths. Never overwrite conflicting local findings."""
        self._authorize()
        data = self._index(store, head)
        restored_bytes = 0
        with self.review._locked():
            self._bind_local_run()
            for label, value in data["notes"].items():
                path = self.notes[label]
                existing = self.review._read(path)
                if value is None or (existing is not None and existing != value):
                    raise ValueError("conflicting_checkpoint_note")
            if include_media:
                for label, digest in data["videos"].items():
                    path, item = self.videos[label]
                    if path.exists():
                        verify_video(path, item)
                        continue
                    body = self._get(store, "video:"+label, digest, min(item["bytes"], MAX_MEDIA))
                    if len(body) != item["bytes"] or hashlib.sha256(body).hexdigest() != item["sha256"]:
                        raise ValueError("invalid_restored_video")
                    folder = self.review.run
                    for k in SCOPE:
                        folder = private_dir(folder / item[k])
                    fd = os.open(path.with_suffix(".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
                    with os.fdopen(fd, "r+") as lock:
                        fcntl.flock(lock, fcntl.LOCK_EX)
                        if path.exists():
                            verify_video(path, item)
                        else:
                            with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
                                f.write(body)
                                f.flush()
                                os.fsync(f.fileno())
                            os.replace(f.name, path)
                            _sync(folder)
                    restored_bytes += len(body)
            for label, value in data["notes"].items():
                path = self.notes[label]
                parent = private_dir(path.parent)
                if not path.exists():
                    durable_json(parent / path.name, value)
        return dict(notes=len(data["notes"]), fetched_media_bytes=restored_bytes)

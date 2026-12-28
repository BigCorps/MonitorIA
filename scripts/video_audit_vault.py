"""Encrypted, scope-bound OAuth state for Linux workers sharing a trusted volume."""
import base64
import binascii
import fcntl
import hashlib
import json
import os
import re
import stat
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from video_audit_client import durable_json


class FileVault:
    """Store ciphertext on a protected volume. The operator supplies the key separately."""

    def __init__(self, root, key, *, resource, client_id, organization, principal):
        if not isinstance(key, bytes) or len(key) != 32:
            raise ValueError("vault_key_required")
        if not isinstance(resource, str) or not resource or not re.fullmatch(r"audit-[A-Za-z0-9_-]{12,80}", client_id):
            raise ValueError("invalid_vault_scope")
        self.root = Path(root).absolute()
        if self.root != self.root.resolve():
            raise PermissionError("unsafe_vault_path")
        self.root.mkdir(mode=0o700, exist_ok=True)
        info = self.root.stat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise PermissionError("private_vault_directory_required")
        self.resource = resource
        self.client_id = client_id
        self.aad = json.dumps([
            "monitoria-video-audit-vault-v1", resource, client_id,
            str(UUID(organization)), str(UUID(principal)),
        ], separators=(",", ":")).encode()
        label = hashlib.sha256(self.aad).hexdigest()
        self.file = self.root / (label + ".vault")
        self.lock = self.root / (label + ".lock")
        self.rotation_lock = self.root / (label + ".rotation")
        self.cipher = AESGCM(key)

    def _open(self, path, flags):
        fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            os.close(fd)
            raise PermissionError("unsafe_vault_file")
        return fd

    def _read(self):
        try:
            with os.fdopen(self._open(self.file, os.O_RDONLY), "rb") as f:
                packed = json.load(f)
        except FileNotFoundError:
            return {}
        except (ValueError, UnicodeError):
            raise PermissionError("vault_unreadable") from None
        try:
            nonce = base64.b64decode(packed["nonce"], validate=True)
            ciphertext = base64.b64decode(packed["ciphertext"], validate=True)
            if len(nonce) != 12:
                raise ValueError("bad_nonce")
            state = json.loads(self.cipher.decrypt(nonce, ciphertext, self.aad))
            if (not isinstance(state, dict) or state.get("resource") != self.resource
                    or state.get("client_id") != self.client_id):
                raise ValueError("bad_scope")
            return state
        except (InvalidTag, ValueError, KeyError, TypeError, binascii.Error):
            raise PermissionError("vault_unreadable") from None

    @contextmanager
    def rotation(self):
        with os.fdopen(self._open(self.rotation_lock, os.O_CREAT | os.O_RDWR), "r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    @contextmanager
    def __call__(self):
        with os.fdopen(self._open(self.lock, os.O_CREAT | os.O_RDWR), "r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            state = self._read()
            before = json.dumps(state, sort_keys=True)
            yield state
            after = json.dumps(state, sort_keys=True)
            if after != before:
                if state.get("resource") != self.resource or state.get("client_id") != self.client_id:
                    raise PermissionError("invalid_audience")
                nonce = os.urandom(12)
                ciphertext = self.cipher.encrypt(nonce, after.encode(), self.aad)
                durable_json(self.file, {
                    "nonce": base64.b64encode(nonce).decode(),
                    "ciphertext": base64.b64encode(ciphertext).decode(),
                })

    def initialize(self, state):
        """Create one authorization entry. Use a fresh authorized entry after ambiguity."""
        with self() as current:
            if current:
                raise PermissionError("vault_already_initialized")
            current.update(state)

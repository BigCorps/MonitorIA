"""Volatile, local-only authorization for a *candidate* 1.1.0 recorder.

Use only in an authorized recorder after its existing trusted TLS status
request succeeds. A copy protected by this policy is private/quarantined; it
is NEVER an online grant, and cannot authorize clip assembly, read or upload.
The recorder must still verify the closed original, local scope, private
directory, authorization immediately before commit, disk quota and retention.
Do not serialize an instance or load a grant from a file or an old response.
"""
import math
import re
import time

MAX_MS = 2 * 60 * 60 * 1000
_MAX_RESPONSE_AGE_MS = 60_000
_MAX_CLOCK_DRIFT_MS = 5_000
_UUID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", re.I)
_REV = re.compile(r"[a-f0-9]{64}")
_SCOPE_KEYS = {"purpose", "organizationId", "agentId", "cameraId", "bindingId", "revision"}
_LEASE_KEYS = {"schemaVersion", "capability", "scope", "issuedAtMs", "expiresAtMs", "captureUntilMs"}
_TRANSIENT = {500, 502, 503, 504, 522, 524, "timeout", "network_unavailable"}


def _scope_ok(scope):
    return (isinstance(scope, dict) and set(scope) == _SCOPE_KEYS
            and scope["purpose"] in ("onii", "ordinary")
            and all(isinstance(scope[k], str) and _UUID.fullmatch(scope[k])
                    for k in ("organizationId", "agentId", "cameraId", "bindingId"))
            and isinstance(scope["revision"], str) and _REV.fullmatch(scope["revision"]))


class PrivateCapturePolicy:
    """Distinct from the normal short-lived online authorization.

    The caller serializes these operations with the recorder's commit lock.
    No local restart/resume, transfer or revalidation is implemented here.
    """

    def __init__(self, scope, wall_ms=None, mono_ms=None):
        if not _scope_ok(scope):
            raise ValueError("scope")
        self._scope = dict(scope)
        self._wall = wall_ms or (lambda: time.time_ns() // 1_000_000)
        self._mono = mono_ms or (lambda: time.monotonic_ns() // 1_000_000)
        self._last_issued = -1
        self._lease = None
        self._offline = False
        self._generation = 0
        self._pending = None

    def begin_online_refresh(self):
        """Return an opaque request generation; a newer request supersedes older ones."""
        self._generation += 1
        self._pending = (self._generation,self._wall(),self._mono())
        return self._generation

    def revoke(self):
        """Confirmed denial or local scope change invalidates in-flight responses."""
        self._clear()
        self._pending = None

    def _clear(self):
        self._lease = None
        self._offline = False

    def successful_online_refresh(self, generation, grant, verified_scope):
        """Call ONLY on a fresh authenticated 2xx and verified current binding.

        Missing/malformed grants revoke the optional local permit. The existing
        online capture/transfer path is managed by its own authorization.
        """
        if type(generation) is not int or self._pending is None or generation != self._pending[0]:
            return False
        _,request_wall,request_mono = self._pending
        self._pending = None
        self._clear()
        wall, mono = self._wall(), self._mono()
        if not (isinstance(grant, dict) and set(grant) == _LEASE_KEYS
                and type(grant["schemaVersion"]) is int and grant["schemaVersion"] == 1
                and grant["capability"] == "private_capture_only"
                and _scope_ok(verified_scope) and verified_scope == self._scope
                and _scope_ok(grant["scope"]) and grant["scope"] == self._scope):
            return False
        issue, expiry, entitlement = (grant[k] for k in ("issuedAtMs", "expiresAtMs", "captureUntilMs"))
        if not (all(type(x) is int and x > 0 for x in (issue, expiry, entitlement))
                and all(math.isfinite(x) for x in (wall,mono,request_wall,request_mono))
                and 0 <= mono-request_mono <= _MAX_RESPONSE_AGE_MS
                and abs((wall-request_wall)-(mono-request_mono)) <= _MAX_CLOCK_DRIFT_MS
                and self._last_issued < issue <= wall + _MAX_CLOCK_DRIFT_MS
                and request_wall-_MAX_CLOCK_DRIFT_MS <= issue
                and wall - issue <= _MAX_RESPONSE_AGE_MS
                and max(wall+_MAX_CLOCK_DRIFT_MS, issue) < expiry <= min(issue + MAX_MS, entitlement)):
            return False
        self._last_issued = issue
        # Anchor at request start, not receipt: response latency cannot renew
        # local authority. A conservative wall-clock margin covers clock skew.
        safe_expiry = expiry - _MAX_CLOCK_DRIFT_MS
        deadline = min(request_mono + expiry - issue, mono + safe_expiry - wall)
        if deadline <= mono:
            return False
        self._lease = (issue, safe_expiry, wall, mono, deadline)
        return True

    def failed_online_refresh(self, generation, result):
        """Transient infrastructure failure may use a previously issued permit.

        Rate limit, invalid/unknown status, scope conflict and explicit denial
        never enable offline preservation. No failure ever extends the permit.
        """
        if type(generation) is not int or not 1 <= generation <= self._generation:
            return
        # A delayed explicit denial invalidates any earlier/in-flight grant.
        if result in (401,403,404,409):
            self.revoke()
            return
        if self._pending is None or generation != self._pending[0]:
            return
        self._pending = None
        if type(result) not in (int, str) or result not in _TRANSIENT:
            self.revoke()
        elif self._lease is not None:
            self._offline = True

    def allowed_private_copy(self, local_scope, segment_start_ms, segment_end_ms):
        """Check at copy start AND immediately before atomic commit.

        No inference, file exports, cache revalidation or reading historical
        media are authorized by this decision. The original must be closed.
        """
        if not self._offline or self._lease is None:
            return False
        if not _scope_ok(local_scope) or local_scope != self._scope:
            self.revoke()
            return False
        issue, expiry, base_wall, base_mono, mono_deadline = self._lease
        wall, mono = self._wall(), self._mono()
        if (not all(math.isfinite(x) for x in (wall, mono)) or mono < base_mono
                or wall < base_wall - _MAX_CLOCK_DRIFT_MS
                or abs((wall-base_wall)-(mono-base_mono)) > _MAX_CLOCK_DRIFT_MS
                or mono >= mono_deadline or wall >= expiry):
            self.revoke()
            return False
        return (type(segment_start_ms) is int and type(segment_end_ms) is int
                and issue <= segment_start_ms < segment_end_ms <= min(wall, expiry))

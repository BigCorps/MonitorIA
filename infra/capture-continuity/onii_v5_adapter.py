"""Opt-in adapter for the PR #438 Onii observer, not a second recorder.

The installer must verify the live archive/source binding independently and
pass the exact authorized scope. No lease, credential or image is persisted
by this adapter. Existing observers and the fiscal status poll are reused.
Only an authenticated 503/known transport failure enables quarantine.
"""
import hashlib
import math
import os
import stat
import threading
import re
import urllib.error
import socket
from recorder_control import RecorderControl


def failure_status(exc):
    # Never classify a TLS verification failure, malformed response or
    # unrecognized transport error as temporary authorization.
    if isinstance(exc, urllib.error.HTTPError):
        return exc.code
    reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
    if isinstance(reason, (TimeoutError, socket.timeout)):
        return "timeout"
    if isinstance(reason, (ConnectionRefusedError, ConnectionResetError,
                           ConnectionAbortedError, ConnectionError)):
        return "network_unavailable"
    return "unknown"


def normal_inventory(helper, root):
    """The pinned helper uses rglob; keep its schema without entering quarantine."""
    if root.absolute()!=root.resolve(strict=True):
        raise ValueError("archive_scope")
    rows=[]
    with os.scandir(root) as entries:
        for entry in entries:
            match=helper.NAME.fullmatch(entry.name)
            if not match:
                continue
            try:
                info=entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if stat.S_ISREG(info.st_mode) and info.st_size>0:
                rows.append((info.st_mtime,int(match[1]),int(match[2]),root/entry.name))
    rows.sort()
    if not rows:
        raise ValueError("empty_archive")
    return rows


class FiscalStatusBridge:
    """Wrap only the status poll, not job claims or upload requests."""
    def __init__(self, scope, state, wall_ms=None, mono_ms=None):
        if scope.get("purpose") != "onii":
            raise ValueError("fiscal_scope")
        self.scope = dict(scope)
        self.state = state
        self.control = RecorderControl(scope, self._online, wall_ms, mono_ms)
        self.enabled = True
        self.accounting_failed = False
        self.status_lock = threading.RLock()
        self.status_epoch = 0

    def _online(self):
        window, _ = self.state.get()
        now = self.control._wall()/1000
        return bool(window and window[0] < now < window[1])

    def refresh(self, request, parse_time):
        with self.status_lock:
            self.status_epoch += 1
            epoch = self.status_epoch
            gen = self.control.begin()
        try:
            obj = request()
            if not isinstance(obj, dict) or obj.get("ok") is not True:
                raise ValueError("invalid_status")
            start, end = parse_time(obj["captureFrom"]), parse_time(obj["captureUntil"])
            days = obj["days"]
            if (not math.isfinite(start) or not math.isfinite(end) or not start < end or not isinstance(days, list)
                    or any(not isinstance(d, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) for d in days)):
                raise ValueError("invalid_status")
        except Exception as exc:
            # In the opted-in path, known failure closes normal use at once.
            # The prior grant, if still valid, is only for private capture.
            status = failure_status(exc)
            with self.status_lock:
                if status in (401,403,404,409):
                    self.recovery_denied()
                elif epoch == self.status_epoch:
                    self.state.set(None, [])
                    self.control.failure(gen, status)
            raise
        grant = obj.get("privateCaptureLease")
        if (not isinstance(grant, dict)
                or grant.get("captureFromMs") != round(start*1000)
                or grant.get("captureUntilMs") != round(end*1000)):
            grant = None
        with self.status_lock:
            if epoch != self.status_epoch:
                return
            self.control.success(gen, grant if self.enabled else None, self.scope)
            # Ordinary online behavior remains governed by the existing verified
            # fiscal status, not by the optional lease. An older response cannot
            # restore access after a recovery denial.
            self.state.set((start, end), days)

    def recovery_denied(self):
        with self.status_lock:
            self.status_epoch += 1
            self.control.revoke()
            self.state.set(None, [])

    def attach(self, source, archive, observer):
        self.control.attach(archive, source, lambda: observer.total,
                            observer.max_bytes, observer.min_free)

    def quarantined_bytes(self):
        if self.accounting_failed:
            return self.control.store.max_bytes
        return self.control.store.bytes if self.control.store else 0

    def watch(self):
        return self.enabled and self.control.watch_offline()

    def closed(self, name, fd, observed_ms):
        if not self.enabled or not self.control.watch_offline():
            return "denied"
        return self.control.closed(name, fd, observed_ms)

    def maintain(self, observer, promote=False):
        """Caller holds the observer's guard and, for promotion, archive_lock.
        No private files are promoted on an expired or negative status.
        """
        if not self.control.store:
            return
        try:
            self.control.store.rotate()
            if promote and self.enabled and not self.accounting_failed:
                count, size = self.control.promote()
                observer.count += count
                observer.total += size
        except (OSError, ValueError, RuntimeError):
            # A partial rename or uncertain ledger must not free capacity
            # until the next supervised reconciliation. Do not raise into
            # the recorder or stop its source/normal recovery worker.
            self.disable(accounting_unknown=True)
            observer.counters["private_accounting_error"] += 1

    def disable(self, accounting_unknown=False):
        with self.status_lock:
            self.accounting_failed |= accounting_unknown
            self.enabled = False
            self.control.revoke()


def render(source, expected_sha256):
    """Transform a verified PR #438 generated build, not V4/distributed Agent.

    This is intentionally a candidate, not an installer. The importing
    launcher must supply a trusted scope to main(scope=...), with helpers
    from a verified private directory. Default main() remains unchanged.
    """
    if (not re.fullmatch(r"[0-9a-f]{64}", expected_sha256)
            or hashlib.sha256(source.encode()).hexdigest() != expected_sha256):
        raise ValueError("source_hash")
    def once(old, new):
        nonlocal source
        if source.count(old) != 1:
            raise ValueError("unexpected_observer")
        source = source.replace(old, new)
    once("def api(helper,token,day=None,body=None):\n    params={\"daily\":\"1\"}",
         "def api(helper,token,day=None,body=None,lease=False):\n    params={\"daily\":\"1\"}\n    if lease and day is None and body is None: params[\"captureLease\"]=\"1\"")
    once("                                state.set(None,[]); break",
         "                                if getattr(state,'continuity',None): state.continuity.recovery_denied()\n                                else: state.set(None,[])\n                                break")
    once("            if e.code in (401,403): state.set(None,[])\n            log(\"RECUPERACAO_AGUARDANDO\"",
         "            if e.code in (401,403):\n                if getattr(state,'continuity',None): state.continuity.recovery_denied()\n                else: state.set(None,[])\n            log(\"RECUPERACAO_AGUARDANDO\"")
    once("def recover(helper,args,token,state):",
         """def _continuity_online(state):
    if not getattr(state,'continuity',None): return True
    current,_=state.get()
    return bool(current and current[0]<time.time()<current[1])

def recover(helper,args,token,state):""")
    once("                for day in days:\n                    result=api(helper,token,day)",
         "                for day in days:\n                    if not _continuity_online(state): break\n                    result=api(helper,token,day)\n                    if not _continuity_online(state): break")
    once("                                with state.archive_lock:\n                                    out,seconds=build_daily",
         "                                with state.archive_lock:\n                                    if not _continuity_online(state): break\n                                    out,seconds=build_daily")
    once("                                claim=api(helper,token,day,{\"action\":\"claim\",\"saleId\":sale})\n                                if not claim.get(\"ready\"):",
         "                                if not _continuity_online(state): break\n                                claim=api(helper,token,day,{\"action\":\"claim\",\"saleId\":sale})\n                                if not _continuity_online(state): break\n                                if not claim.get(\"ready\"):")
    once("                                    sha,size=helper.upload(claim[\"signedUrl\"],out,args.storage_host)\n                                    api(helper,token,day,",
         "                                    sha,size=helper.upload(claim[\"signedUrl\"],out,args.storage_host)\n                                    if not _continuity_online(state): break\n                                    api(helper,token,day,")
    once("                        try: rows=helper.inventory(args.archive)",
         "                        try:\n                            if getattr(state,'continuity',None):\n                                from onii_v5_adapter import normal_inventory\n                                rows=normal_inventory(helper,args.archive)\n                            else: rows=helper.inventory(args.archive)")
    once("def refresh(helper,token,state):\n    obj=api(helper,token)",
         "def refresh(helper,token,state):\n    if getattr(state,'continuity',None):\n        return state.continuity.refresh(lambda: api(helper,token,lease=True),helper.dt)\n    obj=api(helper,token)")
    once("        self.pending = {}\n", "        self.pending = {}\n        self.observed_ms = {}\n        self.continuity = getattr(state,'continuity',None)\n")
    once("    def snapshot(self):", """    def used(self):
        return self.total + (self.continuity.quarantined_bytes() if self.continuity else 0)

    def snapshot(self):""")
    once("        auth = self._authorization()\n        if not auth:\n            return\n        if len(self.pending)",
         "        auth = self._authorization()\n        if not auth and not (self.continuity and self.continuity.watch()):\n            return\n        observed_ms = time.time_ns()//1_000_000\n        if len(self.pending)")
    once("            self.pending[name] = [fd, wd, auth, time.monotonic(), False]",
         "            self.pending[name] = [fd, wd, auth, time.monotonic(), False]\n            self.observed_ms[name] = observed_ms")
    once("        fd, wd, *_ = self.pending.pop(name)",
         "        fd, wd, *_ = self.pending.pop(name)\n        self.observed_ms.pop(name,None)")
    once("        if self.total + size > self.max_bytes", "        if self.used() + size > self.max_bytes")
    once("""            if self._authorization() != item[2] or time.monotonic() - item[3] > _E_TTL:""",
         """            private = bool(self.continuity and self.continuity.watch())
            normal = item[2] is not None and self._authorization() == item[2]
            if (not normal and not private) or time.monotonic() - item[3] > _E_TTL:""")
    once("                    result = self._commit(name, item, afd)\n                    self.counters[result] += 1",
         """                    if private:
                        try:
                            result = self.continuity.closed(name,item[0],self.observed_ms[name])
                            self.counters['private_'+result] += 1
                        except (OSError,ValueError,RuntimeError):
                            self.continuity.disable(accounting_unknown=True)
                            self.counters['private_error'] += 1
                    elif normal:
                        result = self._commit(name, item, afd)
                        self.counters[result] += 1""")
    once("    capture = _EarlyCapture(source, archive, state)\n    capture.thread.start()",
         "    capture = _EarlyCapture(source, archive, state)\n    if capture.continuity: capture.continuity.attach(source,archive,capture)\n    capture.thread.start()")
    once("def main():\n    p=argparse", "def main(scope=None):\n    p=argparse")
    once("    state=State()\n    capture=start_early_capture",
         "    state=State()\n    if scope is not None:\n        from onii_v5_adapter import FiscalStatusBridge\n        state.continuity=FiscalStatusBridge(scope,state)\n    capture=start_early_capture")
    once("                if e.code in (401,403): state.set(None,[])\n                log(\"AUTORIZACAO_AGUARDANDO\"",
         "                if e.code in (401,403) and not getattr(state,'continuity',None): state.set(None,[])\n                log(\"AUTORIZACAO_AGUARDANDO\"")
    # Preserve both ledgers under the existing guard, and never recurse into
    # quarantine from the fiscal assembly path. No independent scheduler.
    once("                        capture.total,capture.count=inventory(args.archive,time.time(),purge=True)",
         """                        capture.total,capture.count=inventory(args.archive,time.time(),purge=True)
                        if capture.continuity: capture.continuity.maintain(capture)""")
    once("            try: refresh(helper,token,state)\n            except urllib.error.HTTPError",
         """            try:
                refresh(helper,token,state)
                if capture.continuity and state.archive_lock.acquire(blocking=False):
                    try:
                        with capture.guard: capture.continuity.maintain(capture,promote=True)
                    finally: state.archive_lock.release()
            except urllib.error.HTTPError""")
    once("window,capture.total,time.time(),capture.pending,capture)", "window,capture.used(),time.time(),capture.pending,capture)")
    old="current,capture.total,time.time(),capture)"
    if source.count(old)!=2:
        raise ValueError("unexpected_ledger")
    source=source.replace(old,"current,capture.used(),time.time(),capture)")
    compile(source,"onii-continuity-candidate","exec")
    return source

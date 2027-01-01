"""One shared control path for the fiscal and ordinary private observers.

Fiscal status is received directly over its existing HTTPS request. The
ordinary observer receives only volatile status envelopes over its local,
authenticated Agent relay. Neither path issues a new cloud request per TS.
"""
import contextlib
import threading
import time
from private_capture import PrivateCapturePolicy
from quarantine import QuarantineStore

class RecorderControl:
    def __init__(self, scope, online, wall_ms=None, mono_ms=None):
        self.scope=dict(scope)
        self.online=online # existing online authorization; must not acquire this lock again unless RLock
        self.lock=threading.RLock()
        self.policy=PrivateCapturePolicy(scope,wall_ms,mono_ms)
        self._wall=wall_ms or (lambda:time.time_ns()//1_000_000)
        self.last_relay=0
        self.store=None

    def begin(self):
        with self.lock:return self.policy.begin_online_refresh()

    def success(self,generation,grant,scope):
        with self.lock:return self.policy.successful_online_refresh(generation,grant,scope)

    def failure(self,generation,result):
        with self.lock:self.policy.failed_online_refresh(generation,result)

    def revoke(self):
        with self.lock:self.policy.revoke()

    def relay(self,envelope):
        """Invoke ONLY after verifying the local Agent socket peer and path.
        The relay sends each fresh outcome once, never a cached grant on a
        transient result. A new recorder must see an online response issued
        after its startup before it can retain anything offline.
        """
        with self.lock:
            if not isinstance(envelope,dict) or envelope.get("scope")!=self.scope:
                self.policy.revoke();return False
            seq=envelope.get("sequence")
            if type(seq) is not int or seq<=0:
                self.policy.revoke();return False
            if seq<self.last_relay:
                self.policy.revoke();return False
            if seq==self.last_relay:return False
            self.last_relay=seq
            if set(envelope)=={"schemaVersion","scope","sequence","outcome","requestWallMs","grant"} and type(envelope.get("schemaVersion")) is int and envelope["schemaVersion"]==1 and envelope["outcome"]=="online":
                gen=self.policy.begin_relayed_refresh(envelope["requestWallMs"])
                return gen is not None and self.policy.successful_online_refresh(gen,envelope["grant"],self.scope)
            if set(envelope)=={"schemaVersion","scope","sequence","outcome","status"} and type(envelope.get("schemaVersion")) is int and envelope["schemaVersion"]==1 and envelope["outcome"]=="failure":
                gen=self.policy.begin_online_refresh()
                self.policy.failed_online_refresh(gen,envelope["status"]);return True
            self.policy.revoke();return False

    @contextlib.contextmanager
    def private_permit(self,scope,start,end):
        with self.lock:
            yield self.policy.epoch if self.policy.allowed_private_copy(scope,start,end) else None

    @contextlib.contextmanager
    def release_permit(self,scope,start,end,ticket):
        with self.lock:
            yield bool(self.online() and self.policy.allowed_online_promotion(scope,start,end,ticket))

    def attach(self,archive,source,normal_bytes,max_bytes,min_free):
        if self.store is not None:raise ValueError("attached")
        self.store=QuarantineStore(archive,source,self.scope,self.private_permit,self.release_permit,
                                  normal_bytes,max_bytes,min_free,wall=lambda:self._wall()/1000)
        return self.store

    def watch_offline(self):
        """Decision to hold an FD only; it never authorizes copying."""
        now=self._wall()
        with self.private_permit(self.scope,now-1,now) as ticket:return ticket is not None

    def closed(self,name,fd,observed_ms):
        """Existing close notification only. Capture timestamps are host-side
        bounds; final MP4/session validation must still prove coverage. Use a
        conservative 30s lower bound for the existing 2s TS recorder, and
        disallow a held descriptor older than its normal 30s observer budget.
        """
        if self.store is None:return "disabled"
        import os
        end=os.fstat(fd).st_mtime_ns//1_000_000
        if type(observed_ms) is not int or not observed_ms<=end<=observed_ms+30_000:return "invalid"
        start=max(int(name[:13]),min(observed_ms,end-30_000)) if name[:13].isdigit() else 0
        if not start:return "invalid"
        return self.store.preserve_closed(name,fd,start,end,True)

    def promote(self):
        if not self.store:return (0,0)
        return self.store.promote()

    def close(self):
        self.revoke()
        if self.store:self.store.close();self.store=None

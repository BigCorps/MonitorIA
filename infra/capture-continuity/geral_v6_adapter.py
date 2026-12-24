"""Candidate integration into the existing GERAL V6 observer, no second writer.

The trusted root launcher must bind actual installation/source/archive/peer to
the exact approved scope and pass a runtime to the generated geral_run.
No user/camera ID, host or production environment is embedded here.
"""
import contextlib
import hashlib
import os
from pathlib import Path
import re
import time
from recorder_control import RecorderControl
from ordinary_relay import OrdinaryRelayServer

class _GuardedControl(RecorderControl):
    def __init__(self, scope, runtime, wall_ms=None, mono_ms=None):
        self.runtime=runtime
        super().__init__(scope,runtime.online,wall_ms,mono_ms)

    @contextlib.contextmanager
    def private_permit(self,scope,start,end):
        self.runtime.poll()
        if not self.runtime.bound_ok():
            self.revoke()
            yield None
            return
        with super().private_permit(scope,start,end) as ticket:
            yield ticket

    @contextlib.contextmanager
    def release_permit(self,scope,start,end,ticket):
        self.runtime.poll()
        with super().release_permit(scope,start,end,ticket) as allowed:
            yield allowed

class GeralRuntime:
    def __init__(self, scope, source, archive, socket_path, verify_peer, group,
                 *, owner=0, wall_ms=None, mono_ms=None, mono=time.monotonic):
        if scope.get("purpose")!="ordinary":
            raise ValueError("ordinary_scope")
        self.scope=dict(scope);self.source=Path(source);self.archive=Path(archive)
        self.ns=None;self.bound=None;self.disabled=False
        self.control=_GuardedControl(scope,self,wall_ms,mono_ms)
        self.server=OrdinaryRelayServer(socket_path,self.control,verify_peer,group,owner=owner,mono=mono)

    def poll(self):
        self.server.poll()

    def close(self):
        self.server.close()
        self.control.close()

    def bind_namespace(self,ns):
        # Match all identity fields from the existing verified installation.
        if (ns["_GCAM"]!=self.scope["cameraId"] or ns["_GORG"]!=self.scope["organizationId"]
                or ns["_GAGENT"]!=self.scope["agentId"] or ns["_GPROF"]!=self.scope["bindingId"]
                or self.source.name!=self.scope["cameraId"] or self.archive!=ns["GERAL_DIR"]):
            raise ValueError("ordinary_binding")
        self.ns=ns

    def _physical(self,stack):
        n=self.ns
        n["_gunpaused"]()
        ident,state,camera,uid=n["_gphysical"](stack)
        dest=n["_gpathdir"](stack,self.archive,2)
        src,out=os.fstat(camera),os.fstat(dest)
        if (self.source.absolute()!=self.source.resolve(strict=True)
                or self.archive.absolute()!=self.archive.resolve(strict=True)
                or not os.path.samestat(src,self.source.lstat())
                or not os.path.samestat(out,self.archive.lstat())):
            raise ValueError("ordinary_path_changed")
        key=(ident,uid,self.scope["revision"],src.st_dev,src.st_ino,out.st_dev,out.st_ino)
        return key,state,camera,dest

    def bound_ok(self):
        if self.disabled or not self.bound or self.ns is None:return False
        try:
            with contextlib.ExitStack() as stack:
                key,state,_,_=self._physical(stack)
                if key!=self.bound:return False
                # Expiry/omission can be a consequence of the explicitly
                # relayed failure; a verified conflicting profile cannot.
                try:
                    revision,_=self.ns["_gprofile"](state,key[1],allow_expired=True,allow_missing=True)
                    return revision is None or revision==self.scope["revision"]
                except FileNotFoundError:
                    return True
        except Exception:
            return False

    def online(self):
        if not self.bound_ok():return False
        try:
            with contextlib.ExitStack() as stack:
                key,state,_,_=self._physical(stack)
                revision,expiry=self.ns["_gprofile"](state,key[1])
                return (key==self.bound and revision==self.scope["revision"]
                        and self.control._wall()<expiry*1000 and self.normal_allowed(expiry))
        except Exception:
            return False

    def normal_allowed(self,expiry=None):
        """A known failure/EOF cannot keep using the older short-lived profile.
        If the relay is unavailable, a subsequently renewed, verified normal
        profile may restore legacy operation (not private capture).
        """
        self.poll()
        if not self.server.blocked_since_ms:return True
        try:
            if expiry is None:
                with contextlib.ExitStack() as stack:
                    key,state,_,_=self._physical(stack)
                    _,expiry=self.ns["_gprofile"](state,key[1])
            return expiry*1000-60_000>self.server.blocked_since_ms
        except Exception:
            return False

    def note_online_binding(self,key):
        if self.disabled:return
        try:
            with contextlib.ExitStack() as stack:
                actual,state,_,_=self._physical(stack)
                revision,_=self.ns["_gprofile"](state,actual[1])
                if actual!=key or revision!=self.scope["revision"]:
                    self.disabled=True;self.control.revoke();return
                if self.bound is None:
                    self._attach_store()
                    self.bound=actual
                elif self.bound!=actual:
                    self.disabled=True;self.control.revoke()
        except (FileNotFoundError,KeyError):
            # A refresh may omit the profile just as the relay changes state.
            # The prior physical binding is not a new online authorization.
            if not self.private():self.control.revoke()
        except self.ns["_GStop"] as e:
            if str(e)!="PERFIL_VENCIDO":
                self.disabled=True;self.control.revoke()
        except Exception:
            self.disabled=True;self.control.revoke()

    def _attach_store(self):
        if self.control.store:return
        disk=os.statvfs(self.archive)
        self.control.attach(self.archive,self.source,self._volume_other_bytes,
            disk.f_blocks*disk.f_frsize,self.ns["_GRESERVE"])

    def _volume_other_bytes(self):
        d=os.statvfs(self.archive)
        q=self.control.store.bytes if self.control.store else 0
        return max(0,(d.f_blocks-d.f_bavail)*d.f_frsize-q)

    def private(self):
        self.poll()
        return bool(not self.disabled and self.control.store and self.server.client is not None
                    and self.server.blocked_since_ms and self.control.watch_offline())

    def offline_scope(self,stack):
        if not self.private():raise ValueError("private_not_allowed")
        key,_,camera,dest=self._physical(stack)
        if key!=self.bound:
            self.control.revoke();raise ValueError("private_binding_changed")
        return key,time.time()+2,camera,dest # scheduling only, never an online grant

    def closed(self,name,fd,observed_ms):
        try:
            if self.private():return self.control.closed(name,fd,observed_ms)
            return "denied"
        except (OSError,ValueError,RuntimeError):
            self.control.revoke();self.disabled=True
            return "error"

    def maintain(self,promote=False):
        try:
            if not self.control.store:
                if promote or self.ns is None:return (0,0)
                # Rotate orphan files on startup with a verified physical
                # installation only. This does NOT set bound or restore tickets.
                try:
                    with contextlib.ExitStack() as stack:self._physical(stack)
                except Exception:return (0,0)
                self._attach_store()
            if promote:
                if self.disabled or not self.online() or not self.control.store.entries:return (0,0)
                return self.control.store.promote(limit=8)
            self.control.store.rotate()
        except (OSError,ValueError,RuntimeError):
            self.disabled=True;self.control.revoke()
        return (0,0)

    def observer(self,since,ns):
        self.bind_namespace(ns)
        runtime=self
        Base=ns["_GWatcher"]
        class Watcher(Base):
            def __init__(self):
                super().__init__(since)
                self.observed={}
            def _scope(self,stack):
                if runtime.private():
                    if getattr(self,"normal_commit",False):raise ns["_GStop"]("AUTORIZACAO_AGUARDANDO")
                    return runtime.offline_scope(stack)
                if not runtime.normal_allowed():raise ns["_GStop"]("AUTORIZACAO_AGUARDANDO")
                return super()._scope(stack)
            def attach(self):
                private=runtime.private()
                if private and self.key is not None:self.deadline=time.time()+2
                super().attach()
                if not runtime.private():runtime.note_online_binding(self.key)
            def _begin(self,name,source_fd):
                stamp=time.time_ns()//1_000_000
                super()._begin(name,source_fd)
                if name in self.pending:self.observed[name]=stamp
            def _drop(self,name):
                self.observed.pop(name,None)
                super()._drop(name)
            def commit(self,name,item):
                if runtime.private():
                    if getattr(self,"normal_commit",False):return "private_denied"
                    if item[2]!=runtime.bound or not item[4]:return "private_invalid"
                    return "private_"+runtime.closed(name,item[0],self.observed.get(name,0))
                if not runtime.normal_allowed():return "private_denied"
                # Never let the base normal commit use offline _scope.
                # Its two authorization checks must observe an online profile.
                return super().commit(name,item)
            def _authorization(self):
                # Base _begin needs the physical key while private, but the
                # base commit MUST fail if the state changes during its I/O.
                if getattr(self,"normal_commit",False) and runtime.private():
                    raise ns["_GStop"]("AUTORIZACAO_AGUARDANDO")
                return super()._authorization()
        # Wrap normal commit to guard its checks before publishing.
        original=Watcher.commit
        def guarded_commit(watcher,name,item):
            if runtime.private():return original(watcher,name,item)
            watcher.normal_commit=True
            try:return original(watcher,name,item)
            finally:watcher.normal_commit=False
        Watcher.commit=guarded_commit
        return Watcher()


def render(source,expected_sha256):
    """Patch the hash-reviewed private V6 artifact, leaving default mode intact."""
    if (not re.fullmatch(r"[0-9a-f]{64}",expected_sha256)
            or hashlib.sha256(source.encode()).hexdigest()!=expected_sha256):
        raise ValueError("source_hash")
    def once(old,new):
        nonlocal source
        if source.count(old)!=1:raise ValueError("unexpected_geral_observer")
        source=source.replace(old,new)
    once("def _gprofile(state, uid):", "def _gprofile(state, uid, allow_expired=False, allow_missing=False):")
    once("    _gneed(data['schemaVersion'] == 1 and data['agentId'] == _GAGENT, 'AGENTE')\n    item = data['cameras'][_GCAM]",
         """    _gneed(data['schemaVersion'] == 1 and data['agentId'] == _GAGENT, 'AGENTE')
    if allow_missing:
        _gneed(isinstance(data['cameras'],dict), 'PERFIL')
        if _GCAM not in data['cameras']:return None,0
    item = data['cameras'][_GCAM]""")
    once("    _gneed(type(item['expiresAt']) is int and now < item['expiresAt'] <= now + 60000, 'PERFIL_VENCIDO')",
         """    if allow_expired:
        _gneed(type(item['expiresAt']) is int and 0 < item['expiresAt'] <= now + 60000, 'PERFIL')
    else:
        _gneed(type(item['expiresAt']) is int and now < item['expiresAt'] <= now + 60000, 'PERFIL_VENCIDO')""")
    once("def _gsource(stack):\n    ident = _ginstallation()",
         "def _gphysical(stack):\n    ident = _ginstallation()")
    once("    revision, expires = _gprofile(state, vs.st_uid)\n    return ident, state, camera, vs.st_uid, revision, expires",
         "    return ident,state,camera,vs.st_uid\n\ndef _gsource(stack):\n    ident,state,camera,uid=_gphysical(stack)\n    revision,expires=_gprofile(state,uid)\n    return ident,state,camera,uid,revision,expires")
    once("def _gcycle(dest, since, resume, held=()):",
         "def _gcycle(dest, since, resume, held=(), continuity=None):")
    once("        def authorize():\n            _gunpaused()",
         "        def authorize():\n            if continuity and (continuity.private() or not continuity.normal_allowed()):raise _GStop('AUTORIZACAO_AGUARDANDO')\n            _gunpaused()")
    once("        rows = _gclosed(camera, uid, since, _gtime.time())",
         "        if continuity:authorize()\n        rows = _gclosed(camera, uid, since, _gtime.time())")
    once("since, added = _gcycle(dest, since, resume, cap.pending)",
         "since, added = _gcycle(dest, since, resume, cap.pending, continuity)")
    once("def geral_run(since):", "def geral_run(since,continuity=None):")
    once("    cap = _GWatcher(since)", "    cap = continuity.observer(since,globals()) if continuity else _GWatcher(since)")
    once("            now = time.monotonic()\n            if now >= next_clean:",
         "            now = time.monotonic()\n            if continuity: continuity.poll()\n            if now >= next_clean:")
    once("                next_clean = time.monotonic()+300\n            if cap.notify",
         "                if continuity: continuity.maintain()\n                next_clean = time.monotonic()+300\n            if cap.notify")
    once("            if now >= next_scan or resume:\n                with _gctx.ExitStack() as stack:",
         """            if continuity and continuity.private():
                next_scan=time.monotonic()+5
            elif now >= next_scan or resume:
                if continuity:
                    if not continuity.normal_allowed():raise _GStop("AUTORIZACAO_AGUARDANDO")
                    recovered,_=continuity.maintain(promote=True)
                    cap.counters["private_promoted"]+=recovered
                with _gctx.ExitStack() as stack:""")
    once("            detail = ('NOVOS', total-reported)",
         """            detail = ('NOVOS', total-reported)
            if continuity and continuity.private():
                status='GERAL_30H_PRIVADO'
                detail=('QUARENTENA',continuity.control.store.rows)""")
    compile(source,"geral-continuity-candidate","exec")
    return source

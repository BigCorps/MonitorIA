"""Candidate local Linux receiver, one Agent/camera scope per Unix stream.

The root launcher must create the root-owned directory and supply a verifier
for the supervised Agent's real UID/PID/start-time (not client payload).
Never restore authorization from disk. Transport loss invalidates all tickets.
"""
import json
import os
from pathlib import Path
import socket
import stat
import struct
import time

MAX_FRAME = 4096
MAX_SILENCE_S = 180  # local only; tune after observing existing poll cadence


def process_stamp(pid):
    """Linux process start-time from proc; pin alongside the trusted MainPID."""
    if type(pid) is not int or pid <= 0:
        raise ValueError("peer_pid")
    raw=Path(f"/proc/{pid}/stat").read_text()
    tail=raw[raw.rindex(")")+2:].split()
    return int(tail[19])


def pinned_peer(pid, uid, gid, start_tick):
    """Installer must derive these values from the authorized live service."""
    if any(type(x) is not int or x<=0 for x in (pid,uid,gid,start_tick)):
        raise ValueError("peer_identity")
    def matches(peer):
        if peer != (pid,uid,gid):
            return False
        try:
            return process_stamp(pid)==start_tick
        except (OSError,ValueError,IndexError):
            return False
    return matches


class OrdinaryRelayServer:
    def __init__(self, path, control, verify_peer, group, *, owner=0, mono=time.monotonic):
        if control.scope["purpose"]!="ordinary" or type(group) is not int or group<0:
            raise ValueError("relay_scope")
        self.path=Path(path)
        self.control=control
        self.verify_peer=verify_peer
        self.mono=mono
        self.owner=owner
        self.group=group
        self.listener=self.client=None
        self.peer=self.identity=None
        self.parent_id=None
        self.last_at=0.
        self.blocked_since_ms=0
        self.sequence=0
        self.buffer=b""
        try:
            # No unlink/overwrite of another socket; installation handles
            # stale paths only after the old supervised service is stopped.
            self._check_parent(initial=True)
            self.listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
            self.listener.setblocking(False)
            self.listener.bind(str(self.path))
            self.identity=self._id(self.path.lstat())
            os.chown(self.path,owner,group)
            os.chmod(self.path,0o660)
            self._check_path()
            self.listener.listen(2)
        except BaseException:
            self.close()
            raise

    @staticmethod
    def _id(info):
        return info.st_dev,info.st_ino

    def _check_parent(self,initial=False):
        p=self.path.parent
        if self.path.name != self.control.scope["cameraId"]+".sock" or p.absolute()!=p.resolve(strict=True):
            raise ValueError("relay_path")
        info=p.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid!=self.owner or info.st_gid!=self.group
                or info.st_mode&0o027):
            raise ValueError("relay_directory")
        if initial:
            self.parent_id=self._id(info)
        elif self._id(info)!=self.parent_id:
            raise ValueError("relay_directory_changed")

    def _check_path(self):
        self._check_parent()
        info=self.path.lstat()
        if (not stat.S_ISSOCK(info.st_mode) or self._id(info)!=self.identity
                or info.st_uid!=self.owner or info.st_gid!=self.group or stat.S_IMODE(info.st_mode)!=0o660):
            raise ValueError("relay_socket_changed")

    def _drop(self):
        if self.client is not None:
            self.blocked_since_ms=max(self.blocked_since_ms,self.control._wall())
            self.client.close()
        self.client=self.peer=None
        self.buffer=b""
        self.sequence=0
        self.last_at=0.
        self.control.revoke()
        # Only after invalidating prior epoch may an authenticated new
        # connection start its own sequence. Never reuse prior tickets.
        with self.control.lock:
            self.control.last_relay=0

    def close(self):
        self._drop()
        if self.listener is not None:
            self.listener.close()
            self.listener=None
        if self.identity is not None:
            try:
                if self._id(self.path.lstat())==self.identity:
                    self.path.unlink()
            except FileNotFoundError:
                pass
            self.identity=None

    def _accept(self):
        for _ in range(2):
            try: client,_=self.listener.accept()
            except BlockingIOError: break
            try:
                peer=struct.unpack("3i",client.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize("3i")))
                if not self.verify_peer(peer):
                    client.close()
                    continue
                # A legitimate replacement disarms the old epoch. The very
                # first connection must not revoke a request that already began
                # after recorder startup but before the socket was connected.
                if self.client is not None:self._drop()
                self.client,self.peer=client,peer
                self.client.setblocking(False)
                self.last_at=self.mono()
            except (OSError,ValueError,RuntimeError):
                client.close()

    @staticmethod
    def _strict_json(raw):
        def unique(pairs):
            ans={}
            for k,v in pairs:
                if k in ans:raise ValueError("duplicate_key")
                ans[k]=v
            return ans
        return json.loads(raw,object_pairs_hook=unique)

    def poll(self):
        """Nonblocking, bounded: called in the existing GERAL observer loop.
        No additional network, thread, cron, database read or query.
        """
        if self.listener is None:return
        try:
            self._check_path()
            self._accept()
            if self.client is None:return
            if not self.verify_peer(self.peer) or self.mono()-self.last_at>MAX_SILENCE_S:
                self._drop();return
            # At most one 4KiB receive per observer tick. Complete last
            # message before accepting another; a malformed stream revokes.
            try: data=self.client.recv(MAX_FRAME)
            except BlockingIOError:return
            if not data:
                self._drop();return
            self.buffer+=data
            handled=0
            while b"\n" in self.buffer:
                raw,self.buffer=self.buffer.split(b"\n",1)
                handled+=1
                if not raw or len(raw)>=MAX_FRAME or handled>8:raise ValueError("relay_frame")
                obj=self._strict_json(raw)
                if (not isinstance(obj,dict) or type(obj.get("sequence")) is not int
                        or obj["sequence"]!=self.sequence+1
                        or not self.control.relay(obj)):
                    raise ValueError("relay_rejected")
                self.sequence+=1
                self.last_at=self.mono()
                if obj["outcome"]=="failure":
                    self.blocked_since_ms=max(self.blocked_since_ms,self.control._wall())
                else:
                    self.blocked_since_ms=0
            if len(self.buffer)>=MAX_FRAME:raise ValueError("relay_frame")
        except (OSError,ValueError,RuntimeError,UnicodeError,RecursionError):
            self._drop()

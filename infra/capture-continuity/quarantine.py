"""Same-filesystem private quarantine for already closed originals.

The existing observer supplies its verified source FD, exact camera scope
and conservative time bounds. The existing archive guard serializes calls,
including normal-byte accounting, rotation and promotion. Authorization is
a context manager held across the atomic commit; no independent DB poll.
A restarted process may account and expire orphan files, never promote them.
"""
import ctypes
import errno
import hashlib
import os
from pathlib import Path
import re
import secrets
import stat
import time

_FOLDER = ".offline-capture"
_SEG = re.compile(r"[0-9]{13}-[0-9]{6,12}\.ts")
_DISK_NAME = re.compile(r"[0-9a-f]{32}--[0-9]{13}-[0-9]{6,12}\.ts")
_TMP = re.compile(r"\.pending-[0-9a-f]{32}")
_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
_MAX_SEGMENT = 4 * 1024**2
_MAX_ROWS = 65_000
_RETENTION = 30 * 3600
_RENAME_NOREPLACE = 1

def _same(a,b):
    return (a.st_dev,a.st_ino)==(b.st_dev,b.st_ino)

def _private(s,owner):
    return stat.S_ISDIR(s.st_mode) and s.st_uid==owner and not s.st_mode&0o077

def _file(s,owner):
    return stat.S_ISREG(s.st_mode) and s.st_uid==owner and s.st_nlink==1 and not s.st_mode&0o077

def _rename_noreplace(src_fd,old,dst_fd,new):
    # No fallback to overwrite or a two-link crash window.
    fn=getattr(ctypes.CDLL(None,use_errno=True),"renameat2",None)
    if fn is None:
        raise OSError(errno.ENOSYS,"renameat2")
    fn.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
    if fn(src_fd,os.fsencode(old),dst_fd,os.fsencode(new),_RENAME_NOREPLACE):
        code=ctypes.get_errno();raise OSError(code,os.strerror(code))

class QuarantineStore:
    def __init__(self,archive,source,scope,permit,release_permit,normal_bytes,max_bytes,min_free,wall=time.time):
        self.archive=Path(archive); self.source=Path(source)
        if (self.archive.absolute()!=self.archive.resolve(strict=True)
            or self.source.absolute()!=self.source.resolve(strict=True)
            or self.archive==self.source or self.archive in self.source.parents or self.source in self.archive.parents
            or self.source.name!=scope["cameraId"] or self.source.parent.name!="clip-buffer"):
            raise ValueError("directory_scope")
        self.scope=dict(scope);self.permit=permit;self.release_permit=release_permit
        self.normal_bytes=normal_bytes;self.max_bytes=max_bytes;self.min_free=min_free;self.wall=wall
        self.owner=os.geteuid();self.afd=self.sfd=self.qfd=None
        self.entries={};self.run=secrets.token_hex(16);self.bytes=0;self.rows=0
        try:
            self.afd=os.open(self.archive,_FLAGS);self.sfd=os.open(self.source,_FLAGS)
            self.aid=os.fstat(self.afd);self.sid=os.fstat(self.sfd)
            if not _private(self.aid,self.owner) or self.sid.st_mode&0o022:
                raise ValueError("permissions")
            try:os.mkdir(_FOLDER,0o700,dir_fd=self.afd)
            except FileExistsError:pass
            self.qfd=os.open(_FOLDER,_FLAGS,dir_fd=self.afd);self.qid=os.fstat(self.qfd)
            if not _private(self.qid,self.owner) or self.qid.st_dev!=self.aid.st_dev:
                raise ValueError("quarantine_permissions")
            self.rotate()
        except BaseException:
            self.close()
            raise

    def close(self):
        for name in ("qfd","sfd","afd"):
            fd=getattr(self,name,None)
            if fd is not None:
                os.close(fd);setattr(self,name,None)
        self.entries.clear()

    def _scope(self):
        if not (_same(self.archive.lstat(),self.aid) and _private(self.archive.lstat(),self.owner)
                and _same(self.source.lstat(),self.sid)
                and self.source.lstat().st_uid==self.sid.st_uid
                and not self.source.lstat().st_mode&0o022
                and _same(os.stat(_FOLDER,dir_fd=self.afd,follow_symlinks=False),self.qid)
                and _private(os.fstat(self.qfd),self.owner)):
            raise ValueError("directory_changed")

    def rotate(self):
        self._scope();now=self.wall();total=count=0
        with os.scandir(self.qfd) as entries:
            for entry in entries:
                if not (_DISK_NAME.fullmatch(entry.name) or _TMP.fullmatch(entry.name)):
                    raise ValueError("unexpected_quarantine_entry")
                s=entry.stat(follow_symlinks=False)
                if not _file(s,self.owner): raise ValueError("quarantine_file")
                if now-s.st_mtime>_RETENTION or (_TMP.fullmatch(entry.name) and now-s.st_mtime>600):
                    os.unlink(entry.name,dir_fd=self.qfd);self.entries.pop(entry.name,None)
                else:
                    total+=s.st_size;count+=1
                    if count>_MAX_ROWS:raise ValueError("quarantine_limit")
        self.bytes,self.rows=total,count

    def _space(self,size):
        free=os.fstatvfs(self.qfd)
        return (self.rows<_MAX_ROWS and self.normal_bytes()+self.bytes+size<=self.max_bytes
                and free.f_bavail*free.f_frsize-size>=self.min_free)

    def preserve_closed(self,name,fd,start_ms,end_ms,closed):
        """No fallback scan guesses closure. Called only from the inode close observer."""
        if not closed or not _SEG.fullmatch(name) or type(start_ms) is not int or type(end_ms) is not int:
            return "invalid"
        self._scope()
        s=os.fstat(fd)
        stamp=s.st_mtime_ns//1_000_000
        if (not stat.S_ISREG(s.st_mode) or s.st_uid!=self.sid.st_uid or s.st_dev!=self.sid.st_dev
            or s.st_nlink>1 or not 752<=s.st_size<=_MAX_SEGMENT or s.st_size%188
            or not start_ms<end_ms or end_ms-start_ms>30_000 or end_ms!=stamp
            or start_ms<int(name[:13]) or stamp<self.wall()*1000-_RETENTION*1000):
            return "invalid"
        # The held FD must be the exact observed entry or a pruned inode. A
        # replacement basename can never be copied/overwritten as this file.
        try: live=os.stat(name,dir_fd=self.sfd,follow_symlinks=False)
        except FileNotFoundError:
            if s.st_nlink!=0:return "conflict"
        else:
            if not _same(live,s) or not stat.S_ISREG(live.st_mode):return "conflict"
        disk_name=self.run+"--"+name
        if disk_name in self.entries:return "existing"
        try:os.stat(name,dir_fd=self.afd,follow_symlinks=False);return "existing"
        except FileNotFoundError:pass
        with self.permit(self.scope,start_ms,end_ms) as ticket:
            if ticket is None:return "denied"
        if not self._space(s.st_size):return "limited"
        data=os.pread(fd,s.st_size,0)
        if len(data)!=s.st_size or data[::188]!=b"G"*(len(data)//188):return "invalid"
        tmp=".pending-"+secrets.token_hex(16)
        out=os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=self.qfd)
        try:
            with os.fdopen(out,"wb") as writer:
                writer.write(data);writer.flush()
                os.utime(writer.fileno(),ns=(s.st_mtime_ns,s.st_mtime_ns));os.fsync(writer.fileno())
            after=os.fstat(fd)
            if (not _same(s,after) or s.st_size!=after.st_size or s.st_mtime_ns!=after.st_mtime_ns or after.st_nlink>1):
                return "invalid"
            try:live=os.stat(name,dir_fd=self.sfd,follow_symlinks=False)
            except FileNotFoundError:
                if after.st_nlink!=0:return "conflict"
            else:
                if not _same(live,after):return "conflict"
            self._scope()
            with self.permit(self.scope,start_ms,end_ms) as fresh:
                if fresh is None or fresh!=ticket:return "denied"
                if not self._space(s.st_size):return "limited"
                try:_rename_noreplace(self.qfd,tmp,self.qfd,disk_name)
                except FileExistsError:return "existing"
                self.entries[disk_name]=(start_ms,end_ms,s.st_size,s.st_mtime_ns,hashlib.sha256(data).digest(),ticket)
                self.bytes+=s.st_size;self.rows+=1
                os.fsync(self.qfd)
                return "preserved"
        finally:
            try:os.unlink(tmp,dir_fd=self.qfd)
            except FileNotFoundError:pass

    def promote(self,limit=256):
        """A fresh online grant for the exact original scope/interval is required.
        Existing canonical archive is not searched recursively by consumers.
        Orphan files from prior runs are never promoted.
        """
        self._scope();promoted=promoted_bytes=0
        if type(limit) is not int or not 1<=limit<=256:raise ValueError("limit")
        for disk_name,(start,end,size,mtime,sha,ticket) in list(self.entries.items())[:limit]:
            # Rotate attempted entries: collisions or expired tickets cannot starve the tail.
            self.entries[disk_name]=self.entries.pop(disk_name)
            name=disk_name.split("--",1)[1]
            with self.release_permit(self.scope,start,end,ticket) as allowed:
                if not allowed:continue
            if end<self.wall()*1000-_RETENTION*1000:continue
            fd=os.open(disk_name,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=self.qfd)
            try:
                s=os.fstat(fd)
                if not _file(s,self.owner) or s.st_size!=size or s.st_mtime_ns!=mtime:continue
                data=os.pread(fd,size,0)
                if len(data)!=size or hashlib.sha256(data).digest()!=sha:continue
                if not _same(s,os.stat(disk_name,dir_fd=self.qfd,follow_symlinks=False)):continue
                self._scope()
                with self.release_permit(self.scope,start,end,ticket) as fresh:
                    if not fresh or end<self.wall()*1000-_RETENTION*1000:continue
                    try:_rename_noreplace(self.qfd,disk_name,self.afd,name)
                    except FileExistsError:continue
                    self.bytes-=size;self.rows-=1;del self.entries[disk_name]
                    promoted+=1;promoted_bytes+=size
                    os.fsync(self.afd);os.fsync(self.qfd)
            finally:os.close(fd)
        return promoted,promoted_bytes

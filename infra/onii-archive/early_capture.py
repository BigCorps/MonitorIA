"""Opt-in Linux observer for the single authorized Onii source/archive pair."""
import collections
import ctypes
import os
import pathlib
import re
import secrets
import select
import shutil
import stat
import struct
import threading
import time

_E_TS = re.compile(r"([0-9]{13})-([0-9]{6,12})\.ts")
_E_CREATE, _E_CLOSE = 0x100, 8
_E_RESET = 0x4000 | 0x2000 | 0x800 | 0x400 | 0x8000
_E_PACKET = struct.Struct("iIII")
_E_MAX = 4 * 1024**2
_E_TTL = 30
_E_SLOTS = 12
_E_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC | os.O_NOFOLLOW


def _e_same(a, b):
    return a.st_dev == b.st_dev and a.st_ino == b.st_ino


def _e_watch(lib, notify, fd, mask):
    path = os.fsencode("/proc/self/fd/%d" % fd)
    wd = lib.inotify_add_watch(notify, path, ctypes.c_uint32(mask))
    if wd < 0:
        raise OSError(ctypes.get_errno(), "inotify watch")
    return wd


class _EarlyCapture:
    def __init__(self, source, archive, state):
        self.source, self.archive = pathlib.Path(source), pathlib.Path(archive)
        self.state = state
        # The V4 main loop holds this guard across each scan and ledger
        # update. A long MP4 build holds archive_lock, never this guard.
        self.guard = threading.Lock()
        self.count = self.total = 0
        self.counters = collections.Counter()
        self.pending = {}
        self.stopping = threading.Event()
        self.ready = threading.Event()
        self.online = False
        self.limited = False
        self.max_bytes = globals().get("MAX_BYTES", 24 * 1024**3)
        self.min_free = globals().get("MIN_FREE", 20 * 1024**3)
        self.retention = min(30 * 3600, globals().get("RETENTION", 30 * 3600))
        # No writes until the initial count succeeds, even if the first
        # scheduled V4 purge cannot acquire the recovery lock.
        with os.scandir(self.archive) as entries:
            for entry in entries:
                if re.fullmatch(r"[0-9]{13}-[0-9]+\.ts", entry.name):
                    s = entry.stat(follow_symlinks=False)
                    if stat.S_ISREG(s.st_mode):
                        self.count += 1
                        self.total += s.st_size
        self.thread = threading.Thread(target=self._run, name="onii-early", daemon=True)

    def snapshot(self):
        return dict(self.counters, online=self.online, held=len(self.pending))

    def stop(self):
        self.stopping.set()
        self.thread.join(3)

    def _auth(self):
        # Caller holds State.lock. State.get() in V4 uses this same deadline.
        s = self.state
        now = time.time()
        if (s.window and s.window[0] < now < s.window[1]
                and time.monotonic() < s.deadline and not self.stopping.is_set()):
            return (s.window, getattr(s, "capture_epoch", 0))
        return None

    def _authorization(self):
        with self.state.lock:
            return self._auth()

    def scan_valid(self, source, info):
        # The fallback may have missed both events or timed out with an
        # unfinished writer. Require a successor for a newly observed file.
        match = _E_TS.fullmatch(source.name)
        if (not match or info.st_nlink != 1 or info.st_size > _E_MAX
                or info.st_size < 752 or info.st_size % 188
                or int(match[1]) / 1000 > info.st_mtime):
            return False
        # One evicted successor must not suppress its predecessor as well.
        for offset in range(1, 18):
            successor = source.with_name(f"{match[1]}-{int(match[2])+offset:06d}.ts")
            try:
                after = successor.lstat()
            except FileNotFoundError:
                continue
            except OSError:
                return False
            return stat.S_ISREG(after.st_mode) and after.st_mtime_ns >= info.st_mtime_ns
        return False

    def publish(self, tmp, target, auth, stamp):
        """Commit legacy scans under the *same* authorization as the scan."""
        if not auth:
            return False
        with self.state.lock:
            if self._auth() != auth:
                return False
            start, end = auth[0]
            if not max(start + 10, time.time() - self.retention) <= stamp <= end:
                return False
            os.link(tmp, target)
            return True

    def _begin(self, name, source_fd):
        if not _E_TS.fullmatch(name):
            return
        if name in self.pending:
            self._drop(name)
            self.counters["conflict"] += 1
            return
        auth = self._authorization()
        if not auth:
            return
        if len(self.pending) >= _E_SLOTS:
            self.counters["overflow"] += 1
            return
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
        fd = os.open(name, flags, dir_fd=source_fd)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                return
            # A second watch on the inode survives an unlink by Agent prune.
            # Never assume that a pause or a stable size means FFmpeg closed it.
            wd = _e_watch(self.lib, self.notify, fd, _E_CLOSE)
            self.pending[name] = [fd, wd, auth, time.monotonic(), False]
            self.counters["opened"] += 1
            fd = None
        finally:
            if fd is not None:
                os.close(fd)

    def _drop(self, name):
        fd, wd, *_ = self.pending.pop(name)
        try:
            self.lib.inotify_rm_watch(self.notify, wd)
        finally:
            try:
                os.close(fd)
            except OSError:
                self.counters['close_error'] += 1

    def _events(self, source_fd, wd):
        data = os.read(self.notify, 65536)
        pos = 0
        while pos < len(data):
            which, flags, _, size = _E_PACKET.unpack_from(data, pos)
            pos += _E_PACKET.size
            name = os.fsdecode(data[pos:pos + size].split(b"\x00", 1)[0])
            pos += size
            if flags & 0x4000 or (which == wd and flags & _E_RESET):
                raise OSError("watch reset")
            if which != wd:
                if flags & _E_CLOSE:
                    for item in self.pending.values():
                        if item[1] == which:
                            item[4] = True
                continue
            try:
                if flags & _E_CREATE:
                    self._begin(name, source_fd)
                elif flags & _E_CLOSE and name in self.pending:
                    # The writer may have closed before the inode watch
                    # was installed. Require the directory entry to match.
                    item = self.pending[name]
                    if _e_same(os.fstat(item[0]), os.stat(name, dir_fd=source_fd,
                                                         follow_symlinks=False)):
                        item[4] = True
            except OSError:
                # The Agent can unlink a still-open segment. In that case
                # its inode watch, not a path lookup, confirms closure.
                if flags & _E_CREATE:
                    self.counters["unavailable"] += 1

    def _commit(self, name, item, afd):
        fd, _, auth, _, _ = item
        info = os.fstat(fd)
        size = info.st_size
        start, end = auth[0]
        now = time.time()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink > 1 or
                not 752 <= size <= _E_MAX or size % 188 or
                not max(start + 10, now - self.retention, int(name[:13]) / 1000)
                <= info.st_mtime <= min(end, now) or self._authorization() != auth):
            return "invalid"
        try:
            os.stat(name, dir_fd=afd, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            return "existing"
        if self.total + size > self.max_bytes or shutil.disk_usage(afd).free - size < self.min_free:
            self.limited = True
            return "limited"
        data = os.pread(fd, size, 0)
        if len(data) != size or data[::188] != b"\x47" * (size // 188):
            return "invalid"
        tmp = ".copy-early-" + secrets.token_hex(12)
        out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC,
                      0o600, dir_fd=afd)
        try:
            with os.fdopen(out, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.utime(stream.fileno(), ns=(info.st_atime_ns, info.st_mtime_ns))
                os.fsync(stream.fileno())
            after = os.fstat(fd)
            if (after.st_size != size or after.st_mtime_ns != info.st_mtime_ns
                    or after.st_nlink > 1 or not _e_same(self.archive.lstat(), os.fstat(afd))):
                return "invalid"
            if shutil.disk_usage(afd).free < self.min_free:
                self.limited = True
                return "limited"
            try:
                live = os.stat(name,dir_fd=self.sfd,follow_symlinks=False)
            except FileNotFoundError:
                if os.fstat(fd).st_nlink != 0:
                    return "conflict"
            else:
                if not _e_same(live,after):
                    return "conflict"
            with self.state.lock:
                if self._auth() != auth or info.st_mtime < time.time() - self.retention:
                    return "revoked"
                try:
                    os.link(tmp, name, src_dir_fd=afd, dst_dir_fd=afd, follow_symlinks=False)
                except FileExistsError:
                    return "existing"
                self.count += 1
                self.total += size
                return "rescued" if not after.st_nlink else "copied"
        finally:
            os.unlink(tmp, dir_fd=afd)

    def _drain(self, afd):
        for name, item in list(self.pending.items()):
            if self._authorization() != item[2] or time.monotonic() - item[3] > _E_TTL:
                self.counters["expired"] += 1
            elif not item[4] or not self.guard.acquire(False):
                continue
            else:
                try:
                    result = self._commit(name, item, afd)
                    self.counters[result] += 1
                except OSError:
                    self.counters["io_error"] += 1
                finally:
                    self.guard.release()
            self._drop(name)

    def _listen(self):
        if (self.source.absolute() != self.source.resolve(strict=True) or
                self.archive.absolute() != self.archive.resolve(strict=True) or
                self.source == self.archive or self.archive in self.source.parents
                or self.source in self.archive.parents):
            raise ValueError("scope")
        fds = []
        try:
            sfd = os.open(self.source, _E_DIR)
            fds.append(sfd)
            self.sfd = sfd
            afd = os.open(self.archive, _E_DIR)
            fds.append(afd)
            arch = os.fstat(afd)
            if arch.st_uid != os.geteuid() or arch.st_mode & 0o077 or _e_same(arch, os.fstat(sfd)):
                raise ValueError("permissions")
            self.lib = ctypes.CDLL(None, use_errno=True)
            self.notify = self.lib.inotify_init1(os.O_CLOEXEC | os.O_NONBLOCK)
            if self.notify < 0:
                raise OSError("inotify unavailable")
            fds.append(self.notify)
            wd = _e_watch(self.lib, self.notify, sfd, _E_CREATE | _E_CLOSE | 0xc00)
            self.online = True
            self.ready.set()
            while not self.stopping.is_set():
                if select.select([self.notify], [], [], .2)[0]:
                    self._events(sfd, wd)
                if not _e_same(self.source.lstat(), os.fstat(sfd)):
                    raise OSError("source changed")
                self._drain(afd)
        finally:
            self.online = False
            for name in list(self.pending):
                self._drop(name)
            for fd in reversed(fds):
                os.close(fd)

    def _run(self):
        while not self.stopping.is_set():
            try:
                self._listen()
            except (OSError, ValueError, AttributeError, RuntimeError):
                self.counters["restarts"] += 1
                self.stopping.wait(2)


def start_early_capture(source, archive, state):
    capture = _EarlyCapture(source, archive, state)
    capture.thread.start()
    return capture

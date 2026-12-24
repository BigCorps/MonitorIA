"""Local review of newly archived MPEG-TS intervals, with no network I/O."""
import fcntl as _segfcntl
import heapq as _segheap
import json as _segjson
import math as _segmath
import os as _segos
import re as _segre
import stat as _segstat
import subprocess as _segproc

_segname = _segre.compile(r'([0-9]{13})-([0-9]{1,12})\.ts')
_segmax = 32 * 1024**2


def _segvalid(s, root):
    return (_segstat.S_ISREG(s.st_mode) and s.st_dev == root.st_dev
            and s.st_uid == root.st_uid == _segos.geteuid()
            and not s.st_mode & 0o077 and s.st_nlink == 1
            and 752 <= s.st_size <= _segmax and s.st_size % 188 == 0)


def _segnames(fd, now):
    with _segos.scandir(fd) as entries:
        for entry in entries:
            m = _segname.fullmatch(entry.name)
            if m and int(m[1]) <= now * 1000:
                yield int(m[1]), int(m[2]), entry.name


def recent_segments(fd, since, now):
    """Metadata only. A predecessor within this run estimates a closed TS start."""
    if not (_segmath.isfinite(now) and _segmath.isfinite(since) and 0 < since < now):
        return []
    root = _segos.fstat(fd)
    floor = max(since, now - 720)
    rows = {}
    # The archives contain tens of thousands of names. Stat only the tail.
    for run, seq, name in _segheap.nlargest(320, _segnames(fd, now)):
        key = run, seq
        if key in rows:  # Two numeric aliases cannot establish continuity.
            rows[key] = None
            continue
        try:
            s = _segos.stat(name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            continue
        if _segvalid(s, root) and run / 1000 <= s.st_mtime <= now - 4:
            rows[key] = (name, s)
    result = []
    for (run, seq), item in rows.items():
        prev = rows.get((run, seq - 1))
        if not item or not prev:
            continue
        name, s = item
        a, b = prev[1].st_mtime_ns / 1e9, s.st_mtime_ns / 1e9
        if floor <= a < b and .25 <= b - a <= 120:
            result.append((a, b, name, s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns))
    return sorted(result, key=lambda r: r[1])[-300:]


def _segprobe(src, size):
    # The archive is private root:0600. ffprobe reopens /proc/self/fd/N and
    # cannot do so after dropping privilege. Hand it a sealed anonymous copy.
    mem = _segos.memfd_create('segment', _segos.MFD_CLOEXEC | _segos.MFD_ALLOW_SEALING)
    try:
        left = size
        while left:
            chunk = _segos.read(src, min(left, 256 * 1024))
            if not chunk or _segos.write(mem, chunk) != len(chunk):
                return None
            left -= len(chunk)
        if _segos.read(src, 1):
            return None
        # Some Python builds omit the Linux seal constants. Require all four
        # seals from the kernel even on those builds, or reject the probe.
        _segfcntl.fcntl(mem, getattr(_segfcntl, 'F_ADD_SEALS', 1033),
                        getattr(_segfcntl, 'F_SEAL_SEAL', 1) |
                        getattr(_segfcntl, 'F_SEAL_SHRINK', 2) |
                        getattr(_segfcntl, 'F_SEAL_GROW', 4) |
                        getattr(_segfcntl, 'F_SEAL_WRITE', 8))
        _segos.lseek(mem, 0, _segos.SEEK_SET)
        _segos.fchmod(mem, 0o400)
        drop = {}
        if _segos.geteuid() == 0:
            _segos.fchown(mem, 65534, 65534)
            drop = dict(user=65534, group=65534, extra_groups=[])
        r = _segproc.run(['/usr/bin/ffprobe', '-v', 'error', '-f', 'mpegts',
                          '-protocol_whitelist', 'file', '-select_streams', 'v:0',
                          '-show_entries', 'format=duration:stream=codec_type',
                          '-of', 'json', '/proc/self/fd/' + str(mem)],
                         stdin=_segproc.DEVNULL, stdout=_segproc.PIPE, stderr=_segproc.DEVNULL,
                         timeout=4, check=True, pass_fds=(mem,), cwd='/',
                         env={'PATH':'/usr/bin:/bin','LC_ALL':'C','OPENBLAS_NUM_THREADS':'1'}, **drop)
        data = _segjson.loads(r.stdout)
        if not data['streams'] or data['streams'][0].get('codec_type') != 'video':
            return None
        d = float(data['format']['duration'])
        return d if .1 <= d <= 10 else None
    finally:
        _segos.close(mem)


def _segduration(fd, root, row, cache):
    name = row[2]
    def current(s):
        return _segvalid(s, root) and (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns) == row[3:]
    flags = _segos.O_RDONLY | _segos.O_NOFOLLOW | _segos.O_NONBLOCK | _segos.O_CLOEXEC
    src = _segos.open(name, flags, dir_fd=fd)
    try:
        st = _segos.fstat(src)
        if not current(st):
            return None
        key = row[3:] + (st.st_ctime_ns,)
        d = cache.get(key)
        if d is None:
            d = _segprobe(src, st.st_size)
        after = _segos.stat(name, dir_fd=fd, follow_symlinks=False)
        if d is None or not .1 <= d <= 10 or not current(after) or after.st_ctime_ns != st.st_ctime_ns:
            return None
        if key not in cache:
            if len(cache) >= 640:
                cache.pop(next(iter(cache)))
            cache[key] = d
        return d
    finally:
        _segos.close(src)


def check_span(fd, segments, since, lo, hi, cache):
    """Probe only a new candidate [lo, hi). Duration alone never establishes sync."""
    if not all(_segmath.isfinite(x) for x in (since, lo, hi)) or since <= 0 or hi <= lo or hi - lo > 20:
        return 'unverified'
    if lo < since:
        return 'gap'
    rows = sorted((s for s in segments if s[0] < hi and s[1] > lo), key=lambda s: s[1])
    if not rows or rows[0][0] > lo or rows[-1][1] < hi:
        return 'gap'
    previous = None
    for row in rows:
        a, b, name = row[:3]
        m = _segname.fullmatch(name)
        if not m or a < since or not a < b or b != row[6] / 1e9:
            return 'unverified'
        run, seq = int(m[1]), int(m[2])
        if previous is not None:
            if (run, seq) != (previous[0], previous[1]+1) or a > previous[2]:
                return 'gap'
            if a < previous[2]:
                return 'clock'
        previous = run, seq, b
    try:
        root = _segos.fstat(fd)
        drift = 0.0
        for i, row in enumerate(rows):
            d = _segduration(fd, root, row, cache)
            if d is None:
                return 'unverified'
            a, b = row[:2]
            delta = b - a - d
            drift += delta
            if b-d < since or abs(delta) > 1.5 or abs(drift) > 3:
                return 'clock'
            if not i and b-d > lo + .3:
                return 'gap'
    except (OSError, _segproc.SubprocessError, ValueError, TypeError, KeyError, IndexError, AttributeError):
        return 'unverified'
    return 'duration_ok'

"""Append after segments.py. An archive timestamp locates a candidate only.
It provides no evidence of clock alignment between cameras."""
import time as _pairtime

_pair_fail = (OSError, OverflowError, TypeError, ValueError, IndexError,
              KeyError, AttributeError, _segproc.SubprocessError)
_pair_horizon = 30 * 3600


def _pair_numbers(*values):
    return all(type(v) in (int, float) and _segmath.isfinite(v) for v in values)


def _pair_root(fd):
    if type(fd) is int and fd >= 0:
        st = _segos.fstat(fd)
        if (_segstat.S_ISDIR(st.st_mode) and st.st_uid == _segos.geteuid()
                and not st.st_mode & 0o077):
            return st
    return None


def pair_index(fd, since, now, lo, hi):
    """Build once per archive and batch, retaining only nearby metadata."""
    try:
        if not _pair_numbers(since, now, lo, hi) or not 0 < since < now or hi < lo:
            return []
        floor = max(since, now - _pair_horizon)
        if hi < floor or lo >= now - 4:
            return []
        root = _pair_root(fd)
        if root is None:
            return []
        left, right = max(floor, lo - 12), min(now - 4, hi + 12)
        # The filename prefix is a generation start, not a segment timestamp.
        # Include one predecessor and one successor's worth of metadata.
        meta = {}
        for i, (run, seq, name) in enumerate(_segnames(fd, now)):
            if i >= 150000:
                return []
            if run / 1000 > right:
                continue
            key = run, seq
            if key in meta:
                meta[key] = None
                continue
            try:
                st = _segos.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            if (_segvalid(st, root) and max(run / 1000, left - 12) <= st.st_mtime
                    <= min(now - 4, right + 12)):
                meta[key] = (name, st)
        answer = []
        for (run, seq), item in meta.items():
            prev = meta.get((run, seq - 1))
            if not item or not prev:
                continue
            name, st = item
            a, b = prev[1].st_mtime_ns / 1e9, st.st_mtime_ns / 1e9
            if floor <= a < b and a < right and left < b and .25 <= b - a <= 11.5:
                answer.append((a, b, name, st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns))
        return sorted(answer, key=lambda x: x[1])
    except _pair_fail:
        return []


def _pair_unique(fd, root, generation, sequence):
    # Reject numeric aliases, including a name inserted after indexing.
    item = None
    for width in range(len(str(sequence)), 13):
        name = generation + '-' + str(sequence).zfill(width) + '.ts'
        try:
            st = _segos.stat(name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            continue
        if item is not None or not _segvalid(st, root):
            return None
        item = (name, st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
    return item


def _opaque_exterior(polygon):
    # Only convex, trusted masks. Black out every pixel outside the crop
    # while retaining full-frame coordinates and scale.
    if not 3 <= len(polygon) <= 12:
        raise ValueError('mask')
    points = [(p['x'],p['y']) for p in polygon]
    if not all(_pair_numbers(x,y) and 0<=x<=1 and 0<=y<=1 for x,y in points):
        raise ValueError('mask')
    tests = []
    for (x,y),(u,v) in zip(points,points[1:]+points[:1]):
        projections = [(a-x)*(v-y)-(b-y)*(u-x) for a,b in points]
        if max(projections)>1e-8 or min(projections)>=-1e-8:
            raise ValueError('nonconvex')
        tests.append(f'lte((X/W-{x:.7f})*({v-y:.7f})-(Y/H-{y:.7f})*({u-x:.7f}),0)')
    keep = '*'.join(tests)
    return 'geq=' + ':'.join(f"{plane}='if({keep},{plane}(X,Y),{neutral})'"
                             for plane,neutral in [('lum',16),('cb',128),('cr',128)])


def _pair_decode(data, offset, polygon=None):
    # Input and result travel over anonymous pipes only. No file paths,
    # archive descriptors, inherited credentials or network protocols.
    if not _pair_numbers(offset) or not 0 <= offset < 10:
        return None
    drop = {}
    if _segos.geteuid() == 0:
        drop = dict(user=65534, group=65534, extra_groups=[])
    # An output seek after -i can run geq on every preceding frame. First
    # select by timestamp, then keep just one frame in the trimmed stream.
    filters = (f"trim=start={offset:.6f},trim=end_frame=1,setpts=PTS-STARTPTS,"
               "scale=w='min(1280,iw)':h='min(872,ih)':"
               "force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1")
    if polygon is not None:
        filters += ',format=yuv420p,' + _opaque_exterior(polygon)
    r = _segproc.run(['/usr/bin/ffmpeg', '-nostdin', '-v', 'error', '-xerror',
                      '-max_alloc', '33554432', '-filter_threads', '1', '-threads', '1',
                      '-max_pixels', '4194304', '-f', 'mpegts', '-protocol_whitelist', 'pipe',
                      '-noautorotate', '-i', 'pipe:0',
                      '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1',
                      '-vf', filters, '-frames:v', '1', '-pix_fmt', 'yuvj420p',
                      '-c:v', 'mjpeg', '-q:v', '3', '-threads', '1', '-f', 'image2pipe', 'pipe:1'],
                     input=data, stdout=_segproc.PIPE, stderr=_segproc.DEVNULL,
                     timeout=5, check=True, close_fds=True, cwd='/',
                     env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'OPENBLAS_NUM_THREADS': '1'},
                     **drop)
    b = r.stdout
    if 100 <= len(b) <= 4 * 1024**2 and b.startswith(b'\xff\xd8\xff') and b.endswith(b'\xff\xd9'):
        return b
    return None


def pair_jpeg(fd, rows, at, since, cache, polygon=None):
    """One frame from one eligible interval [a,b), or None. Cache durations only."""
    try:
        now = _pairtime.time()
        if (not _pair_numbers(at, since) or not 0 < since <= at < now - 4
                or at < now - _pair_horizon or len(rows) > 150000):
            return None
        chosen = None
        for row in rows:
            if len(row) != 7 or not _pair_numbers(*row[:2]):
                return None
            if row[0] <= at < row[1]:
                if chosen is not None:
                    return None
                chosen = row
        if chosen is None:
            return None
        a, b, name = chosen[:3]
        match = _segname.fullmatch(name)
        root = _pair_root(fd)
        floor = max(since, now - _pair_horizon)
        if (not match or not root or int(match[2]) < 1 or int(match[1])/1000 > a
                or a < floor or b > now - 4 or not .25 <= b - a <= 11.5
                or any(type(n) is not int for n in chosen[3:]) or b != chosen[6]/1e9):
            return None
        def identities():
            return tuple(_pair_unique(fd, root, match[1], n)
                         for n in (int(match[2]) - 1, int(match[2])))
        before = identities()
        prev, target = before
        if not prev or not target or prev[4]/1e9 != a or target[:-1] != chosen[2:]:
            return None
        duration = _segduration(fd, root, chosen, cache)
        if (duration is None or not _pair_numbers(duration) or abs(b - a - duration) > 1.5
                or b - duration < floor or at < b - duration):
            return None
        flags = _segos.O_RDONLY | _segos.O_NOFOLLOW | _segos.O_NONBLOCK | _segos.O_CLOEXEC
        with _segos.fdopen(_segos.open(name, flags, dir_fd=fd), 'rb') as f:
            def current():
                st = _segos.fstat(f.fileno())
                return (_segvalid(st, root) and (st.st_dev, st.st_ino, st.st_size,
                        st.st_mtime_ns, st.st_ctime_ns) == target[1:])
            if not current():
                return None
            data = f.read(chosen[5] + 1)
            if len(data) != chosen[5] or data[::188] != b'G' * (len(data)//188) or not current():
                return None
            image = (_pair_decode(data, at - (b - duration)) if polygon is None
                     else _pair_decode(data, at - (b - duration), polygon))
            if (current() and before == identities()
                    and min(a, b - duration) >= _pairtime.time() - _pair_horizon):
                return image
    except _pair_fail:
        pass
    return None

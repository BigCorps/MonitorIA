"""Independent partial evidence from private, authorized MPEG-TS archives on Linux.

Call parts() with one camera's chronological V3 inventory and one 140 s request.
The callback must raise on revocation. Bounds are estimated source wall time
in epoch milliseconds. No fragment by itself certifies complete fiscal coverage.
"""
import contextlib
import fcntl
import json
import math
import os
from pathlib import Path
import selectors
import stat
import statistics
import subprocess
import time
from typing import NamedTuple


_MIB = 1024**2
_MAX_INPUT = 24*_MIB
_MAX_OUTPUT = 26*_MIB
_MAX_ROWS = 200
_SEGMENTS = 64
_JITTER = 250  # milliseconds, per adjacent pair AND accumulated over the block
_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK


class _Bad(Exception):
    pass


def _require(ok):
    if not ok:
        raise _Bad()


class _TS(NamedTuple):
    begin: int
    end: int
    run: int
    index: int
    name: str
    identity: tuple
    media: tuple
    payload: bytes


def _fresh(st):
    return (stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid()
            and st.st_nlink == 1 and not st.st_mode & 0o077
            and 5 <= time.time()-st.st_mtime < 30*3600
            and 752 <= st.st_size <= 4*_MIB and st.st_size % 188 == 0)


def _identity(st):
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size


@contextlib.contextmanager
def _folder(parent):
    _require(parent.is_absolute() and '..' not in parent.parts and parent.anchor == '/')
    fd = os.open('/', _FLAGS | os.O_DIRECTORY)
    try:
        for part in parent.parts[1:]:
            child = os.open(part, _FLAGS | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        st = os.fstat(fd)
        _require(st.st_uid == os.geteuid() and not st.st_mode & 0o022)
        yield fd
    finally:
        os.close(fd)


@contextlib.contextmanager
def _sealed(data):
    fd = os.memfd_create('private-media', os.MFD_ALLOW_SEALING | os.MFD_CLOEXEC)
    try:
        _require(os.write(fd, data) == len(data))
        os.lseek(fd, 0, os.SEEK_SET)
        fcntl.fcntl(fd, getattr(fcntl, 'F_ADD_SEALS', 1033), 15)
        os.fchmod(fd, 0o400)
        if os.geteuid() == 0:
            os.fchown(fd, 65534, 65534)
        yield fd
    finally:
        os.close(fd)


def _run(argv, limit, timeout, fds, stdin=subprocess.DEVNULL):
    """No shell, credentials, URLs or filenames supplied by the caller."""
    drop = dict(user=65534, group=65534, extra_groups=[]) if os.geteuid() == 0 else {}
    deadline = time.monotonic()+timeout
    output = bytearray()
    with subprocess.Popen(argv, stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          close_fds=True, pass_fds=fds, bufsize=0, cwd='/',
                          env={'LC_ALL':'C', 'PATH':'/usr/bin:/bin', 'OPENBLAS_NUM_THREADS':'1'},
                          **drop) as p:
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(p.stdout, selectors.EVENT_READ)
                while True:
                    left = deadline-time.monotonic()
                    _require(left > 0 and sel.select(left))
                    chunk = os.read(p.stdout.fileno(), 65536)
                    if not chunk:
                        break
                    _require(len(output)+len(chunk) <= limit)
                    output.extend(chunk)
            _require(p.wait(timeout=max(0, deadline-time.monotonic())) == 0)
        finally:
            if p.poll() is None:
                p.kill()
                p.wait()
    return bytes(output)


def _fdpath(fd):
    return '/proc/self/fd/'+str(fd)


_FF = ['-v','error','-max_alloc',str(64*_MIB),'-threads','1']
_DECODE = ['/usr/bin/ffmpeg','-nostdin','-xerror',*_FF,'-err_detect','explode']


def _inspect(fd, fmt):
    opts = ['-select_streams','v:0'] if fmt == 'mpegts' else []
    raw = _run(['/usr/bin/ffprobe',*_FF,'-protocol_whitelist','file','-f',fmt,*opts,
                '-show_entries','stream=codec_name,codec_type,width,height,duration:packet=pts_time,dts_time,flags',
                '-of','json','-i',_fdpath(fd)], 4*_MIB, 20, (fd,))
    obj = json.loads(raw)
    st, = obj['streams']
    shape = st['codec_name'], st['width'], st['height']
    _require(st['codec_type']=='video' and shape[0] in ('h264','hevc')
             and 0 < shape[1] <= 4096 and 0 < shape[2] <= 4096)
    ms = round(1000*float(st['duration']))
    packets = obj['packets']
    _require(100 <= ms <= (10000 if fmt == 'mpegts' else 160000)
             and len(packets)>=2 and 'K' in packets[0]['flags']
             and all('C' not in p['flags'] for p in packets))
    # Check both the display and decode clocks. B frames can reorder PTS.
    for key in ('pts_time','dts_time'):
        ts = [float(p[key]) for p in packets]
        if key == 'pts_time':
            ts.sort()
        delta = [y-x for x,y in zip(ts,ts[1:])]
        period = statistics.median(delta)
        _require(all(0 < d <= min(.5,max(.20,period*3)) for d in delta))
        _require(abs((ts[-1]-ts[0]+period)*1000-ms) <= _JITTER)
    return shape, ms, len(packets)


def _load(folder, row):
    t, run, idx, path = row
    _require(path.name == f'{run:013d}-{idx:06d}.ts' and len(path.name)==23
             and 0 < run <= t*1000 and idx >= 0)
    fd = os.open(path.name, _FLAGS, dir_fd=folder)
    with os.fdopen(fd,'rb') as f:
        st = os.fstat(fd)
        _require(_fresh(st) and st.st_mtime == t and st.st_dev == os.fstat(folder).st_dev)
        data = f.read(st.st_size+1)
        _require(_identity(os.fstat(fd)) == _identity(st))
    _require(len(data)==st.st_size and data[::188] == b'G'*(len(data)//188))
    with _sealed(data) as mem:
        media = _inspect(mem, 'mpegts')
    end = round(t*1000)
    return _TS(end-media[1], end, run, idx, path.name, _identity(st), media, data)


def _remux(group):
    with contextlib.ExitStack() as stack:
        fds = tuple(stack.enter_context(_sealed(p.payload)) for p in group)
        manifest = ''.join("file 'file:"+_fdpath(i)+"'\n" for i in fds).encode()
        index = stack.enter_context(_sealed(manifest))
        clip = _run([*_DECODE,'-protocol_whitelist','pipe,file','-f','concat','-safe','0',
                     '-i','pipe:0','-map','0:v:0','-map_metadata','-1','-map_chapters','-1',
                     '-an','-sn','-dn','-c:v','copy','-movflags','frag_keyframe+empty_moov+default_base_moof',
                     '-f','mp4','pipe:1'], _MAX_OUTPUT, 45, fds, index)
    with _sealed(clip) as fd:
        shape, ms, packets = _inspect(fd, 'mov')
        _require(shape==group[0].media[0] and packets==sum(x.media[2] for x in group))
        _require(abs(ms-sum(x.media[1] for x in group)) <= _JITTER
                 and abs(ms-(group[-1].end-group[0].begin)) <= _JITTER)
        _run([*_DECODE,'-protocol_whitelist','file','-f','mov','-i',_fdpath(fd),
              '-map','0:v:0','-an','-f','null','-'], 0, 65, (fd,))
    return clip


_RECOVERABLE = (_Bad, OSError, ValueError, TypeError, KeyError, IndexError,
                OverflowError, subprocess.SubprocessError)


def _emit(group, folder, authorize, retries):
    if not group:
        return
    authorize()
    try:
        clip = _remux(group)
        for x in group:
            st = os.stat(x.name, dir_fd=folder, follow_symlinks=False)
            _require(_fresh(st) and _identity(st)==x.identity)
    except _RECOVERABLE:
        clip = None
    if clip is None:
        # A damaged packet must not suppress all its healthy neighbours.
        if len(group)>1 and retries[0] > 0:
            retries[0] -= 1
            mid = len(group)//2
            yield from _emit(group[:mid], folder, authorize, retries)
            yield from _emit(group[mid:], folder, authorize, retries)
        return
    authorize()
    yield group[0].begin,group[-1].end,clip


def parts(rows, start_ms, end_ms, authorize):
    """Yield whole, validated, independent source blocks touching a 140 s window.

    Supply a trusted private archive for a single camera. Authorize that
    camera and up to ten seconds of TS boundaries at either end. The caller
    must recheck before publishing. Authorization exceptions always propagate.
    """
    if type(start_ms) is not int or type(end_ms) is not int or end_ms-start_ms != 140000 or start_ms <= 0:
        raise ValueError('invalid_window')
    authorize()
    selected = []
    keys = set()
    for row in rows:
        t, run, idx, path = row
        if type(t) not in (float,int) or not math.isfinite(t):
            raise ValueError('invalid_stamp')
        if not start_ms < round(t*1000) <= end_ms+10000:
            continue
        if (len(selected)>=_MAX_ROWS or not isinstance(path,Path) or not path.is_absolute()
                or type(run) is not int or type(idx) is not int or (run,idx) in keys
                or (selected and (t<=selected[-1][0] or path.parent!=selected[0][3].parent))):
            raise ValueError('ambiguous_inventory')
        selected.append(row)
        keys.add((run,idx))
    if not selected:
        return
    group = []
    retries = [6]
    with contextlib.ExitStack() as stack:
        try:
            folder = stack.enter_context(_folder(selected[0][3].parent))
        except _RECOVERABLE:
            return
        for row in selected:
            authorize()
            try:
                item = _load(folder,row)
                if item.begin>=end_ms or item.begin<start_ms-10000:
                    item = None
            except _RECOVERABLE:
                item = None
            if group:
                last = group[-1]
                if (item is None or last.run!=item.run or item.index!=last.index+1
                        or last.media[0]!=item.media[0] or abs(item.begin-last.end)>_JITTER
                        or abs(item.end-group[0].begin-sum(x.media[1] for x in group)-item.media[1])>_JITTER
                        or len(group)>=_SEGMENTS or sum(len(x.payload) for x in group)+len(item.payload)>_MAX_INPUT):
                    yield from _emit(group,folder,authorize,retries)
                    group = []
            if item is not None:
                group.append(item)
        yield from _emit(group,folder,authorize,retries)

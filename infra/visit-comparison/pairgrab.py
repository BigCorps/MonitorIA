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

# Rubi 2.0 opt-in, local trusted caller only. The legacy pair_jpeg above
# continues to locate approximate frames; it never establishes a civil clock.
# This reader supplies QuadroPTS to the existing sessao_montagem callback.
# It cannot create a capture trail or choose an epoch from media timestamps.
def _rubi_codec_pipe(args, data, pulse, *, limit_out=64*1024**2, timeout=10):
    # Hard limits, including diagnostics; never buffer unrestricted subprocess
    # output, retain source paths, or expose inherited descriptors/credentials.
    import selectors
    pulse()
    drop = (dict(user=65534, group=65534, extra_groups=[])
            if _segos.geteuid() == 0 else {})
    p = _segproc.Popen(args, stdin=_segproc.PIPE, stdout=_segproc.PIPE,
                     stderr=_segproc.PIPE, close_fds=True, cwd='/',
                     env={'PATH':'/usr/bin:/bin','LC_ALL':'C',
                          'OPENBLAS_NUM_THREADS':'1'}, **drop)
    out, err = bytearray(), bytearray()
    cursor = 0
    deadline = _pairtime.monotonic() + timeout
    try:
        with selectors.DefaultSelector() as sel:
            for stream, mask in ((p.stdin,selectors.EVENT_WRITE),
                                 (p.stdout,selectors.EVENT_READ),
                                 (p.stderr,selectors.EVENT_READ)):
                _segos.set_blocking(stream.fileno(),False)
                sel.register(stream, mask)
            while sel.get_map():
                pulse()
                if _pairtime.monotonic() >= deadline:
                    raise ValueError('rubi_codec_timeout')
                for key, _ in sel.select(.1):
                    f = key.fileobj
                    if f is p.stdin:
                        try:
                            n = _segos.write(f.fileno(), data[cursor:cursor+65536])
                        except BlockingIOError:
                            continue
                        cursor += n
                        if cursor == len(data):
                            sel.unregister(f)
                            f.close()
                    else:
                        try:
                            chunk = _segos.read(f.fileno(),65536)
                        except BlockingIOError:
                            continue
                        if not chunk:
                            sel.unregister(f)
                            f.close()
                            continue
                        buf, limit = ((out,limit_out) if f is p.stdout
                                      else (err,1024**2))
                        if len(buf)+len(chunk)>limit:
                            raise ValueError('rubi_codec_budget')
                        buf.extend(chunk)
        if p.wait(timeout=max(.01, deadline-_pairtime.monotonic())) != 0 or cursor!=len(data):
            raise ValueError('rubi_codec_failed')
        pulse()
    finally:
        if p.poll() is None:
            p.kill()
        p.wait()
        for f in (p.stdin,p.stdout,p.stderr):
            f.close()
    return out, err


def _rubi_decode_frames(data, pulse):
    if (type(data) is not bytes or not 752 <= len(data) <= _segmax
            or len(data) % 188 or data[::188] != b'G' * (len(data)//188)):
        raise ValueError('rubi_segment_bytes')
    args = ['/usr/bin/ffmpeg', '-nostdin', '-hide_banner', '-nostats',
            '-v', 'info', '-xerror', '-max_alloc', '33554432',
            '-filter_threads', '1', '-threads', '1', '-max_pixels', '4194304',
            '-copyts', '-f', 'mpegts', '-protocol_whitelist', 'pipe',
            '-noautorotate', '-i', 'pipe:0', '-map', '0:v:0',
            '-an', '-sn', '-dn', '-map_metadata', '-1',
            '-vf', 'format=rgb24,showinfo', '-fps_mode', 'passthrough',
            '-frames:v', '301', '-c:v', 'ppm', '-threads', '1',
            '-f', 'image2pipe', 'pipe:1']
    out, err = _rubi_codec_pipe(args,data,pulse)
    # Parse only showinfo's own frame lines, not arbitrary media tags/metadata.
    # The same decoder wrote the PPM bytes. A changed time base, resolution,
    # missing PTS, dropped/extra frame or unrecognized output is a hard failure.
    lines = [line for line in bytes(err).splitlines()
             if _segre.match(rb'^\[Parsed_showinfo_1 @ 0x[0-9a-f]+\] ',line)]
    config = [line for line in lines if b'config in time_base:' in line]
    if len(config)!=1 or not _segre.search(rb'config in time_base: 1/90000,',config[0]):
        raise ValueError('rubi_codec_timebase')
    frames = [line for line in lines if _segre.search(rb'\] n:\s*',line)]
    if not 1<=len(frames)<=300:
        raise ValueError('rubi_codec_frame_count')
    result = []
    cursor = 0
    geometry = None
    for i,line in enumerate(frames):
        pulse()
        m = _segre.search(rb'\] n:\s*(\d+) pts:\s*(-?\d+) pts_time:',line)
        dim = _segre.search(rb'\bfmt:rgb24\b.*?\bs:(\d+)x(\d+)\b',line)
        if m is None or dim is None or int(m[1])!=i:
            raise ValueError('rubi_codec_frame_metadata')
        w,h = map(int,dim.groups())
        if not 1<=w<=4096 or not 1<=h<=4096 or w*h>4194304:
            raise ValueError('rubi_codec_geometry')
        if geometry is None: geometry=(w,h)
        if geometry!=(w,h):
            raise ValueError('rubi_codec_geometry')
        header = f'P6\n{w} {h}\n255\n'.encode('ascii')
        end = cursor+len(header)+w*h*3
        if end>len(out) or out[cursor:cursor+len(header)]!=header:
            raise ValueError('rubi_codec_pixels')
        pts=int(m[2])
        if not -(2**63)<=pts<2**63:
            raise ValueError('rubi_codec_pts')
        duration=_segre.search(rb'\bduration:\s*(-?\d+)\b',line)
        duration=int(duration[1]) if duration else None
        if duration is not None and duration<0:
            raise ValueError('rubi_codec_duration')
        # Absent/zero codec duration alone is not proof. The independently
        # attested exclusive next boundary is checked in pts_reiniciado.
        result.append((pts%(2**33), duration or None, bytes(out[cursor:end])))
        cursor=end
    if cursor!=len(out):
        raise ValueError('rubi_codec_frame_count')
    pulse()
    return tuple(result)


def rubi_native_frame_reader(proof, *, allowed_origins, enabled=False):
    """Trusted local composition; pass result as sessao_montagem.ler_quadros.

    No fallback to pair_jpeg, mtime, OSD, nominal FPS or retrospective anchors.
    The authenticated trail/repository and opt-in camera pair are resolved
    by the caller, not by an HTTP request or report. This function neither
    opens an archive path nor grants access or publishes any frame.
    """
    if enabled is not True:
        raise ValueError('rubi_reader_disabled_or_scope')
    from hashlib import sha256
    from trilha_captura import ProvaTrilhas
    from pts_arquivo import QuadroPTS
    from pts_reiniciado import decodificador_reiniciado
    if (type(proof) is not ProvaTrilhas
            or type(allowed_origins) is not tuple or len(allowed_origins)!=2
            or allowed_origins != (proof.sincronia.geral.origem,proof.sincronia.caixa.origem)
            or len(set(allowed_origins))!=2):
        raise ValueError('rubi_reader_disabled_or_scope')
    # Reuse the existing exact trail/catalogue validator before starting codec.
    d = decodificador_reiniciado(proof.sincronia,proof.trechos,
             ler_quadros=lambda *a:(),conferir=proof.conferir)
    def read(origin, segment, data):
        if origin not in allowed_origins:
            raise ValueError('rubi_reader_scope')
        cal, mark = d.validar(origin,segment)
        def pulse():
            if (proof.vigiar(proof.sincronia,(),proof.trechos) is not True
                    or proof.conferir(origin,segment,cal,mark) is not True):
                raise ValueError('rubi_reader_revoked')
        pulse()
        if type(data) is not bytes or sha256(data).digest()!=mark.geracao:
            raise ValueError('rubi_reader_generation')
        raw = _rubi_decode_frames(data,pulse)
        ticks=mark.bordas_ticks
        if len(raw)!=len(ticks)-1:
            raise ValueError('rubi_reader_incomplete')
        # Verify the entire decoder output before exposing even the first
        # frame. A later missing PTS/extra frame must not become a partial clip.
        for i,(pts,duration,_) in enumerate(raw):
            if pts!=ticks[i]%(2**33) or (duration is not None and duration!=ticks[i+1]-ticks[i]):
                raise ValueError('rubi_reader_pts_mismatch')
        pulse()
        for pts,duration,pixels in raw:
            pulse()
            yield QuadroPTS(pts,duration,pixels)
        pulse()
    return read


def _rubi_fragment_durations(body, pulse):
    # Strict shape emitted by the local encoder, not a general MP4 parser.
    # Validate one fragment/track/run, zero decode origin, actual per-sample
    # duration and size, no composition offsets or implicit inter-fragment gaps.
    import struct
    v=memoryview(body)
    def fail():
        raise ValueError('rubi_montage_fragment')
    def u32(b,o):
        if o<0 or o+4>len(b): fail()
        return struct.unpack_from('>I',b,o)[0]
    def boxes(b):
        off=0; result=[]
        while off<len(b):
            pulse()
            size=u32(b,off)
            if size<8 or off+size>len(b) or len(result)>=6: fail()
            result.append((bytes(b[off+4:off+8]),off,b[off+8:off+size]))
            off+=size
        return result
    top=boxes(v)
    if [k for k,_,_ in top]!=[b'ftyp',b'moov',b'moof',b'mdat',b'mfra']: fail()
    moof,mdat=top[2],top[3]
    frag=boxes(moof[2])
    if [k for k,_,_ in frag]!=[b'mfhd',b'traf']: fail()
    mfhd=frag[0][2]
    if len(mfhd)!=8 or u32(mfhd,0)!=0 or u32(mfhd,4)!=1: fail()
    traf=boxes(frag[1][2])
    if [k for k,_,_ in traf]!=[b'tfhd',b'tfdt',b'trun']: fail()
    tfhd,tfdt,trun=[x[2] for x in traf]
    if len(tfhd)!=20 or u32(tfhd,0)!=0x020038 or u32(tfhd,4)!=1: fail()
    default_duration=u32(tfhd,8)
    default_size=u32(tfhd,12)
    if not default_size or not 1000<=default_duration<=1000000: fail()
    if bytes(tfdt) not in (b'\x00'*8,b'\x01'+b'\x00'*11): fail()
    flags=u32(trun,0)
    if flags not in (0x1,0x5,0x101,0x105,0x201,0x205,0x301,0x305): fail()
    count,offset=u32(trun,4),u32(trun,8)
    if not 1<=count<=300 or offset!=mdat[1]+8-moof[1]: fail()
    pos=12+4*bool(flags&4)
    durations=[]; payload=0
    for _ in range(count):
        pulse()
        duration=default_duration
        if flags&0x100:
            duration=u32(trun,pos);pos+=4
        size=default_size
        if flags&0x200:
            size=u32(trun,pos);pos+=4
        if not 1000<=duration<=1000000 or not size: fail()
        durations.append(duration);payload+=size
    if pos!=len(trun) or payload!=len(mdat[2]): fail()
    return tuple(durations)


def rubi_native_montage(*, allowed_origins, live, enabled=False):
    """Local codec callbacks (codificar, reabrir) for montar/Sincronia.

    Exact variable frame durations, including unequal clipped boundaries,
    are encoded from the already-attested intervals in integer microseconds.
    No resampling, interpolation or inference from nominal FPS.
    No claim of browser compatibility for lossless RGB H.264.
    """
    from datetime import timedelta
    from montagem_arquivo import Amostra
    from par_privado import Origem
    from comparar_vendas import Janela
    import json

    if (enabled is not True or type(allowed_origins) is not tuple
            or len(allowed_origins) != 2 or len(set(allowed_origins)) != 2
            or any(type(o) is not Origem for o in allowed_origins)
            or not callable(live)):
        raise ValueError('rubi_montage_disabled_or_scope')

    revoked = False
    def pulse(origin, window):
        nonlocal revoked
        if (revoked or origin not in allowed_origins or type(window) is not Janela
                or (origin.organizacao,origin.unidade)!=(window.loja.organizacao,window.loja.unidade)):
            raise ValueError('rubi_montage_revoked_or_scope')
        try:
            if live(origin,window) is True:
                return
        except Exception:
            revoked = True
            raise
        revoked = True
        raise ValueError('rubi_montage_revoked_or_scope')

    def micros(delta):
        return delta // timedelta(microseconds=1)

    def frames(raw, metadata):
        cursor = 0
        for w,h in metadata:
            if not 1<=w<=4096 or not 1<=h<=4096 or w*h>4194304:
                raise ValueError('rubi_montage_geometry')
            head=f'P6\n{w} {h}\n255\n'.encode('ascii')
            end=cursor+len(head)+w*h*3
            if end>len(raw) or raw[cursor:cursor+len(head)]!=head:
                raise ValueError('rubi_montage_pixels')
            yield bytes(raw[cursor:end])
            cursor=end
        if cursor!=len(raw):
            raise ValueError('rubi_montage_frame_count')

    common=['-nostdin','-hide_banner','-nostats','-v','error','-xerror',
            '-max_alloc','33554432','-filter_threads','1','-threads','1','-max_pixels','4194304']
    input_mov=['-f','mov','-protocol_whitelist','pipe','-noautorotate','-i','pipe:0']
    map_video=['-map','0:v:0','-an','-sn','-dn','-map_metadata','-1']

    def encode(origin, window, samples):
        guard=lambda:pulse(origin,window)
        guard()
        _,a,b=window.limites()
        cursor=a
        starts=[]
        durations=[]
        geometry=None
        data=bytearray()
        count=0
        for q in samples:
            guard()
            if (type(q) is not Amostra or q.inicio!=cursor or not cursor<q.fim<=b
                    or type(q.dados) is not bytes):
                raise ValueError('rubi_montage_boundary')
            duration=micros(q.fim-q.inicio)
            if not 1000<=duration<=1000000:
                raise ValueError('rubi_montage_duration')
            starts.append(micros(cursor-a))
            durations.append(duration)
            m=_segre.match(rb'^P6\n([1-9][0-9]{0,3}) ([1-9][0-9]{0,3})\n255\n',q.dados)
            if not m:
                raise ValueError('rubi_montage_pixels')
            w,h=map(int,m.groups())
            if (not 1<=w<=4096 or not 1<=h<=4096 or w*h>4194304
                    or len(q.dados)!=m.end()+w*h*3
                    or (geometry is not None and geometry!=(w,h))):
                raise ValueError('rubi_montage_geometry')
            geometry=(w,h)
            count+=1
            if count>300 or len(data)+len(q.dados)>64*1024**2:
                raise ValueError('rubi_montage_budget')
            data.extend(q.dados)
            cursor=q.fim
        if not count or cursor!=b:
            raise ValueError('rubi_montage_incomplete')
        # The PPM pipe has no timestamps. Assign exact PTS/DTS and sample
        # duration to each encoded packet from the checked input sequence.
        # No B-frames, a single fragment and a bounded numeric expression;
        # independently read the actual sample table and decode afterwards.
        def expr(values):
            # Balanced decision tree bounds evaluator depth for 300 frames.
            def branch(lo,hi):
                if hi-lo==1:
                    return str(values[lo])
                mid=(lo+hi)//2
                return f'if(lt(N\\,{mid})\\,{branch(lo,mid)}\\,{branch(mid,hi)})'
            return branch(0,len(values))
        timing=f'setts=pts={expr(starts)}:dts={expr(starts)}:duration={expr(durations)}:time_base=1/1000000'
        args=['/usr/bin/ffmpeg',*common,'-f','image2pipe','-framerate','10',
              '-protocol_whitelist','pipe','-c:v','ppm','-i','pipe:0',
              *map_video,'-fps_mode','passthrough','-enc_time_base','1/1000000',
              '-c:v','libx264rgb','-pix_fmt','rgb24','-crf','0','-preset','ultrafast',
              '-bf','0','-g','301','-sc_threshold','0','-threads','1',
              '-bsf:v',timing,'-video_track_timescale','1000000',
              '-movflags','+frag_keyframe+empty_moov+default_base_moof',
              '-f','mp4','pipe:1']
        out,_=_rubi_codec_pipe(args,data,guard,limit_out=64*1024**2,timeout=30)
        guard()
        return bytes(out)

    def reopen(origin,window,body):
        guard=lambda:pulse(origin,window)
        guard()
        if type(body) is not bytes or not 1<=len(body)<=64*1024**2:
            raise ValueError('rubi_montage_body')
        _,a,b=window.limites()
        durations=_rubi_fragment_durations(body,guard)
        if sum(durations)!=micros(b-a):
            raise ValueError('rubi_montage_incomplete')
        args=['/usr/bin/ffprobe','-v','error','-max_alloc','33554432',
              '-threads','1','-max_pixels','4194304','-f','mov',
              '-protocol_whitelist','pipe','-i','pipe:0',
              '-show_entries','stream=codec_type,codec_name,time_base,width,height,start_pts,duration_ts:frame=pts,duration,width,height:packet=pts,dts,duration',
              '-of','json']
        raw,_=_rubi_codec_pipe(args,body,guard,limit_out=1024**2,timeout=15)
        report=json.loads(raw)
        streams=report.get('streams',[])
        items=report.get('packets_and_frames',[])
        records=[r for r in items if r.get('type')=='frame']
        packets=[r for r in items if r.get('type')=='packet']
        if (len(streams)!=1 or len(records)!=len(durations) or len(packets)!=len(durations)
                or len(items)!=2*len(durations)
                or streams[0].get('codec_type')!='video' or streams[0].get('codec_name')!='h264'
                or streams[0].get('time_base')!='1/1000000'
                or type(streams[0].get('start_pts')) is not int or streams[0]['start_pts']!=0
                or type(streams[0].get('duration_ts')) is not int
                or streams[0]['duration_ts']!=micros(b-a)):
            raise ValueError('rubi_montage_stream')
        cursor=0
        intervals=[]
        dims=[]
        for r,p,duration in zip(records,packets,durations,strict=True):
            guard()
            pts,w,h=(r.get(k) for k in ('pts','width','height'))
            if (any(type(x) is not int for x in (pts,w,h,p.get('pts'),p.get('dts')))
                    or pts!=cursor or p['pts']!=cursor or p['dts']!=cursor
                    or any('duration' in x and (type(x['duration']) is not int
                                               or x['duration']!=duration) for x in (r,p))
                    or (w,h)!=(streams[0].get('width'),streams[0].get('height'))):
                raise ValueError('rubi_montage_timing')
            intervals.append((a+timedelta(microseconds=cursor),
                              a+timedelta(microseconds=cursor+duration)))
            dims.append((w,h))
            cursor+=duration
        if cursor!=micros(b-a):
            raise ValueError('rubi_montage_incomplete')
        args=['/usr/bin/ffmpeg',*common,*input_mov,*map_video,'-vf','format=rgb24',
              '-fps_mode','passthrough','-frames:v','301','-c:v','ppm',
              '-threads','1','-f','image2pipe','pipe:1']
        raw,_=_rubi_codec_pipe(args,body,guard,timeout=30)
        # Verify entire output count and PPM structure before yielding.
        pixels=tuple(frames(raw,dims))
        guard()
        for (x,y),p in zip(intervals,pixels,strict=True):
            guard()
            yield Amostra(x,y,p)
        guard()
    return encode,reopen

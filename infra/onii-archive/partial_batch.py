"""Private, non-fiscal rescue of the remaining windows of one closed day.

The caller provides the already scoped, authorized read-only list, paths and
a media function. Never embed sale IDs in names or metadata. Do not touch
the fiscal queue. Only a complete pair of verified packages becomes visible.
"""
import bisect
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import time
import zipfile
from zoneinfo import ZoneInfo

ZONE = ZoneInfo('America/Sao_Paulo')
EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)
MIB = 1024**2
LIMIT = 490*MIB
MAX_WINDOWS = 400
MAX_PARTS = 1500
PAD = 4*MIB
LOW_WATER = 230*MIB
SEG = re.compile(r'([0-9]{13})-([0-9]{6})\.ts')
ANGLES = ('CAIXA', 'GERAL')


class Invalid(Exception):
    pass


def require(ok, code):
    if not ok:
        raise Invalid(code)


def _instant(value):
    require(isinstance(value, str) and re.fullmatch(
        r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)', value), 'TIME')
    when = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
    return (when-EPOCH)//dt.timedelta(milliseconds=1)


def local(ms):
    return (EPOCH+dt.timedelta(milliseconds=ms)).astimezone(ZONE)


def clock(ms):
    return local(ms).time().isoformat(timespec='milliseconds')


def select(day, jobs):
    require(isinstance(jobs, list) and 0 < len(jobs) <= 10000, 'JOBS')
    seen, times = set(), set()
    for j in jobs:
        require(isinstance(j, dict) and isinstance(j.get('saleId'), str)
                and re.fullmatch(r'[a-fA-F0-9]{24}',j['saleId'])
                and j['saleId'] not in seen, 'JOB')
        seen.add(j['saleId'])
        a, b = _instant(j.get('start')), _instant(j.get('end'))
        require(b-a==140000 and local(a+130000).date().isoformat()==day, 'DAY')
        times.add((a,b))
    return sorted(times)


def private(path):
    st = path.lstat()
    require(path.is_absolute() and path.resolve()==path and stat.S_ISDIR(st.st_mode)
            and st.st_uid==os.geteuid() and st.st_mode & 0o077 == 0, 'PRIVATE')
    return st.st_dev, st.st_ino


def inventory(folder):
    ident = private(folder)
    rows = []
    with os.scandir(folder) as contents:
        for entry in contents:
            m = SEG.fullmatch(entry.name)
            if not m:
                continue
            try:
                st = entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if stat.S_ISREG(st.st_mode) and 0 <= time.time()-st.st_mtime < 108000:
                rows.append((st.st_mtime,int(m[1]),int(m[2]),folder/entry.name))
    require(private(folder)==ident,'ARCHIVE_CHANGED')
    return sorted(rows)


def _fileinfo(path):
    with path.open('rb') as f:
        os.fsync(f.fileno())
        digest = hashlib.sha256()
        for block in iter(lambda: f.read(MIB), b''):
            digest.update(block)
        sha = digest.hexdigest()
    return dict(bytes=path.stat().st_size, sha256=sha)


def _package(day, camera, rows, windows, dest, authorize, parts):
    meta = dict(schema='monitoria.partial.v1', dia=day, fuso=ZONE.key, camera=camera,
                limite=len(windows)>MAX_WINDOWS, janelas=[])
    timestamps = [row[0] for row in rows]
    files = playable = failed = absent = capped = 0
    with zipfile.ZipFile(dest,'x',compression=zipfile.ZIP_STORED,allowZip64=False) as z:
        for a,b in windows[:MAX_WINDOWS]:
            authorize()
            first = bisect.bisect_right(timestamps,(a-.51)/1000)
            last = bisect.bisect_right(timestamps,(b+10000.51)/1000)
            relevant = rows[first:last]
            w = dict(inicio=clock(a),fim=clock(b),dia_inicio=local(a).date().isoformat(),
                     estado='FALHA' if relevant else 'SEM_COBERTURA',partes=[])
            if files>=MAX_PARTS or z.start_dir>=LIMIT:
                meta['limite'] = True
                w['estado'] = 'LIMITE'
            elif relevant:
                # A discontinuity or failed frame never authorizes bridging.
                if len(relevant)<=200 and all(y[0]>x[0] for x,y in zip(relevant,relevant[1:])):
                    for low, high, blob in parts(relevant,a,b,authorize):
                        require(type(low) is int and type(high) is int and
                                a-10000<=low<high<=b+10000 and high>a and low<b and
                                type(blob) is bytes and 0<len(blob)<=26*MIB,'PART')
                        if (files>=MAX_PARTS or z.start_dir+len(blob)>LIMIT or
                                shutil.disk_usage(dest.parent).free<LOW_WATER+PAD+len(blob)):
                            meta['limite'] = True
                            w['estado'] = 'LIMITE'
                            break
                        authorize()
                        files += 1
                        name = f'parte_{files:04}.mp4'
                        z.writestr(name,blob)
                        w['partes'].append(dict(inicio=clock(low),fim=clock(high),mp4=name,
                                                 sha256=hashlib.sha256(blob).hexdigest()))
                        w['estado']='PARCIAL' if camera=='CAIXA' else 'CONTEXTO'
            meta['janelas'].append(w)
            playable += bool(w['partes'])
            failed += w['estado']=='FALHA'
            absent += w['estado']=='SEM_COBERTURA'
            capped += w['estado']=='LIMITE'
        authorize()
        index = json.dumps(meta,ensure_ascii=False,separators=(',',':')).encode('utf8')
        require(len(index)<2*MIB and shutil.disk_usage(dest.parent).free>LOW_WATER+PAD,'INDEX')
        z.writestr('indice.json',index)
        z.writestr('LEIA-ME.txt',(
            'Uso interno. Horários aproximados em Brasília. Partes independentes de uma única câmera. '
            'Pode haver intervalos em falta, imagens coincidentes entre janelas e bordas extras de até dez segundos. '
            'Não juntar blocos, somar ângulos, atribuir compra ou inferir ausência de pagamento. '
            'Este material não certifica cobertura fiscal completa. Respeite a guarda autorizada.').encode('utf-8-sig'))
    with zipfile.ZipFile(dest) as z:
        require(z.testzip() is None and z.read('indice.json')==index,'ZIP')
    return dict(**_fileinfo(dest),partes=files,com_imagens=playable,sem_segmentos=absent,
                revisar=failed,limite=capped+max(0,len(windows)-MAX_WINDOWS))


def export(day, jobs, archives, root, authorize, parts, *, owner=None):
    """A new, empty, private runtime dir is supplied by the caller per run.
    A subsequent call in the same dir cannot replace a previously exported pair.
    """
    authorize()
    windows = select(day,jobs)
    require(set(archives)==set(ANGLES),'CAMERAS')
    orig = {k:private(archives[k]) for k in ANGLES}
    check = private(root)
    require(len(set(orig.values())|{check})==3 and all(
        root not in folder.parents and folder not in root.parents for folder in archives.values()),'PATHS')
    output = root/'lote'
    require(not output.exists() and not output.is_symlink(),'EXISTS')
    require(shutil.disk_usage(root).free>LOW_WATER+PAD*2,'SPACE')
    stage = Path(tempfile.mkdtemp(prefix='.building-',dir=root))
    try:
        result = dict(dia=day,pendencias=len(jobs),janelas=len(windows),arquivos={})
        files = []
        for cam in ANGLES:
            authorize()
            file = stage/(cam+'.zip')
            require(private(archives[cam])==orig[cam],'CAMERA_CHANGED')
            rows = inventory(archives[cam])
            result['arquivos'][cam] = _package(day,cam,rows,windows,file,authorize,parts)
            files.append(file)
        report = stage/'resumo.json'
        report.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
        files.append(report)
        for file in files:
            os.chmod(file,0o400)
            if owner is not None:
                require(owner[0]>0 and owner[1]>0,'OWNER')
                os.chown(file,*owner)
        authorize(True)
        require(private(root)==check and all(private(archives[k])==orig[k] for k in ANGLES),'CHANGED')
        require(not output.exists() and not output.is_symlink(),'EXISTS')
        if owner is not None:
            os.chown(stage,0,owner[1])
            os.chmod(stage,0o710)
        os.rename(stage,output)
        return result
    finally:
        if stage.exists():
            shutil.rmtree(stage)

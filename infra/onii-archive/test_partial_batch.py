from pathlib import Path
from unittest.mock import patch
import hashlib
import importlib.util
import json
import os
import tempfile
import time
import unittest
import zipfile


def imported(name):
    spec = importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+'.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


b = imported('partial_batch')
media = imported('test_partial_media')


def job(start, sid=1):
    def fmt(ms):
        return b.local(ms).isoformat(timespec='milliseconds')
    return dict(start=fmt(start),end=fmt(start+140000),saleId=f'{sid:024x}')


def grant(*args):
    pass


def mock_parts(rows,start,end,authorize):
    yield start-200,end+200,b'mock'


class Export(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.paths = {name:self.root/name for name in b.ANGLES}
        self.runtime = self.root/'out'
        for path in [*self.paths.values(),self.runtime]:
            path.mkdir(mode=0o700)
        self.start = int(time.time()-400)*1000+385
        self.day = b.local(self.start+130000).date().isoformat()
        self.jobs = [job(self.start)]
        self.out = self.runtime/'lote'

    def sample(self,name='CAIXA',index=1,raw=b'fake'):
        file = self.paths[name]/f'{self.start-9000}-{index:06}.ts'
        file.write_bytes(raw)
        file.chmod(0o600)
        stamp = (self.start+index*2000)*1000000
        os.utime(file,ns=(stamp,stamp))
        return file

    def launch(self,auth=grant,parts=mock_parts):
        return b.export(self.day,self.jobs,self.paths,self.runtime,auth,parts)

    def index(self,cam):
        with zipfile.ZipFile(self.out/(cam+'.zip')) as z:
            self.assertTrue(all(e.compress_type==0 for e in z.infolist()))
            contents = z.read('indice.json')
            self.assertNotIn(self.jobs[0]['saleId'].encode(),contents)
            self.assertNotIn(b'saleId',contents)
            return json.loads(contents)

    def test_real_pair_separate_gap(self):
        raw=media.fixture('128x96')
        for i in (1,2,5): self.sample(index=i,raw=raw)
        self.sample('GERAL',2,raw)
        result=self.launch(parts=media.pm.parts)
        self.assertEqual(result['arquivos']['CAIXA']['partes'],2)
        self.assertEqual(result['arquivos']['GERAL']['partes'],1)
        for cam in b.ANGLES:
            m = self.index(cam)
            self.assertEqual(m['camera'],cam)
            w = m['janelas'][0]
            self.assertEqual(w['estado'],'PARCIAL' if cam=='CAIXA' else 'CONTEXTO')
            self.assertEqual(w['inicio'],b.clock(self.start))
            with zipfile.ZipFile(self.out/(cam+'.zip')) as z:
                for p in w['partes']:
                    self.assertEqual(hashlib.sha256(z.read(p['mp4'])).hexdigest(),p['sha256'])
        self.assertEqual(self.index('CAIXA')['janelas'][0]['partes'][1]['inicio'],b.clock(self.start+8000))

    def test_session_revoked_before_release(self):
        self.sample()
        def revoked(final=False):
            if final:raise PermissionError()
        with self.assertRaises(PermissionError):self.launch(revoked)
        self.assertEqual(list(self.runtime.iterdir()),[])

    def test_read_failure_no_partial_pair(self):
        for cam in b.ANGLES:self.sample(cam)
        def fail(rows,start,end,auth):
            if rows[0][-1].parent==self.paths['GERAL']:raise OSError('gone')
            yield start,end,b'one'
        with self.assertRaises(OSError):self.launch(parts=fail)
        self.assertEqual(list(self.runtime.iterdir()),[])

    def test_invalid_and_missing_are_distinct(self):
        self.sample()
        self.launch(parts=media.pm.parts)
        self.assertEqual(self.index('CAIXA')['janelas'][0]['estado'],'FALHA')
        self.assertEqual(self.index('GERAL')['janelas'][0]['estado'],'SEM_COBERTURA')

    def test_day_and_replay(self):
        self.sample()
        self.jobs.append(job(self.start,2))
        r = self.launch()
        self.assertEqual((r['pendencias'],r['janelas']),(2,1))
        with self.assertRaisesRegex(b.Invalid,'EXISTS'):self.launch()
        self.assertEqual(self.index('CAIXA')['janelas'][0]['estado'],'PARCIAL')
        self.assertEqual((self.out/'CAIXA.zip').stat().st_mode&511,0o400)

    def test_date_boundary(self):
        a=b._instant('2026-12-24T23:59:59.061-03:00')
        self.assertEqual(b.select('2026-12-25',[job(a)]),[(a,a+140000)])
        with self.assertRaisesRegex(b.Invalid,'DAY'):b.select('2026-12-24',[job(a)])
        with self.assertRaisesRegex(b.Invalid,'JOB'):b.select('2026-12-25',[job(a),job(a)])
        with self.assertRaisesRegex(b.Invalid,'TIME'):b.select('2026-12-25',[dict(job(a),start='bad')])
        with self.assertRaisesRegex(b.Invalid,'DAY'):b.select('2026-12-25',[dict(job(a),end=job(a+1)['end'])])

    def test_never_use_wrong_path(self):
        self.paths['GERAL']=self.paths['CAIXA']
        with self.assertRaisesRegex(b.Invalid,'PATHS'):self.launch()
        self.assertFalse(self.out.exists())

    def test_limits_visible(self):
        self.sample()
        with patch.object(b,'LIMIT',2):
            r = self.launch()
        self.assertTrue(self.index('CAIXA')['limite'])
        self.assertEqual(r['arquivos']['CAIXA']['limite'],1)
        self.assertEqual(self.index('CAIXA')['janelas'][0]['estado'],'LIMITE')

    def test_no_space(self):
        with patch.object(b,'LOW_WATER',2**60):
            with self.assertRaisesRegex(b.Invalid,'SPACE'):self.launch()
        self.assertFalse(self.out.exists())

    def test_exclude_symlink(self):
        dst=self.sample()
        path=self.paths['GERAL']/dst.name
        path.symlink_to(dst)
        self.assertEqual(b.inventory(self.paths['GERAL']),[])
        self.assertEqual(len(b.inventory(self.paths['CAIXA'])),1)

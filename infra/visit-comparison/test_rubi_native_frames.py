"""Actual native pipe codec + existing candidate trail; artificial colors only."""
from dataclasses import replace
from datetime import datetime,timedelta,timezone
from hashlib import sha256
from pathlib import Path
import subprocess
import types
import unittest
from unittest.mock import patch
from comparar_vendas import Loja,Janela
from par_privado import Origem
from preservacao import Segmento
from sincronismo_variavel import Calibracao,Sincronia
from trilha_captura import BordaCapturada,EstadoTrilhas,RegistroCaptura,fixar_trilhas
from pts_reiniciado import decodificador_reiniciado

here=Path(__file__).resolve().parent
api=types.ModuleType('assembled_rubi')
for file in (here/'segments.py',here/'pairgrab.py'):
    exec(compile(file.read_bytes(),str(file),'exec'),api.__dict__)

def ts(color):
    return subprocess.check_output(['/usr/bin/ffmpeg','-v','error','-f','lavfi',
        '-i',f'color=c={color}:s=64x48:r=10:d=0.5','-an','-c:v','mpeg2video',
        '-threads','1','-f','mpegts','pipe:1'],timeout=5)

class Native(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data=(ts('blue'),ts('red'))
    def setUp(self):
        a=datetime(2026,12,29,12,tzinfo=timezone.utc)
        l=Loja('art-org','art-unit','art-store')
        j=Janela(l,a,a+timedelta(milliseconds=500))
        val=Janela(l,a-timedelta(seconds=1),a+timedelta(seconds=2))
        self.origins=tuple(Origem(l.organizacao,l.unidade,'inst-'+c,c,'img-'+c,c.encode()*32)
                           for c in ('g','c'))
        self.cals=tuple(Calibracao(o,'s-'+o.camera,a,a,val,
                        timedelta(0),timedelta(milliseconds=200)) for o in self.origins)
        self.sync=Sincronia(*self.cals,j,timedelta(0),lambda *args:())
        self.segs=tuple(Segmento(o.camera,c.serie,1,j,4096,sha256(b).digest(),False)
                       for o,c,b in zip(self.origins,self.cals,self.data))
        self.reg={}
        for o,c,s in zip(self.origins,self.cals,self.segs):
            # Fixed artificial reference independent of reader result.
            edges=tuple(BordaCapturada(135000+i*9000,a+timedelta(milliseconds=i*100),
                                      timedelta(0)) for i in range(6))
            self.reg[o]=RegistroCaptura(o,s.serie,s.numero,s.resumo,b'p'*32,b'e'*32,b'r'*32,
                        'captura_independente_contemporanea',a-timedelta(milliseconds=1),
                        j.fim,c,timedelta(0),edges,b'h'*32)
        self.state=EstadoTrilhas(self.origins,b'v'*32,True)
        self.now=j.fim+timedelta(seconds=1)
    def proof(self):
        return fixar_trilhas(self.sync,tuple(zip(self.origins,self.segs)),
                             ler_estado=lambda:self.state,ler_registro=lambda o,s:self.reg[o],
                             relogio=lambda:self.now)
    def reader(self,p=None):
        return api.rubi_native_frame_reader(p or self.proof(),allowed_origins=self.origins,enabled=True)
    def test_exact_native_frames_through_existing_decoder_both_sources(self):
        p=self.proof()
        reader=self.reader(p)
        d=decodificador_reiniciado(p.sincronia,p.trechos,ler_quadros=reader,conferir=p.conferir)
        frames=[list(d(o,s,b)) for o,s,b in zip(self.origins,self.segs,self.data)]
        self.assertEqual([len(x) for x in frames],[5,5])
        for fs in frames:
            self.assertEqual(fs[0].inicio,self.segs[0].janela.inicio)
            self.assertEqual(fs[-1].fim,self.segs[0].janela.fim)
            self.assertTrue(all(f.dados.startswith(b'P6\n64 48\n255\n') for f in fs))
        self.assertNotEqual(sha256(frames[0][0].dados).digest(),sha256(frames[1][0].dados).digest())
    def test_disabled_and_cross_scope_and_wrong_generation_before_spawn(self):
        p=self.proof()
        with patch.object(api,'_rubi_decode_frames',side_effect=AssertionError('codec launched')):
            with self.assertRaisesRegex(ValueError,'disabled_or_scope'):
                api.rubi_native_frame_reader(p,allowed_origins=self.origins)
            with self.assertRaisesRegex(ValueError,'disabled_or_scope'):
                api.rubi_native_frame_reader(p,allowed_origins=self.origins[::-1],enabled=True)
            reader=self.reader(p)
            with self.assertRaisesRegex(ValueError,'generation'):
                next(reader(self.origins[0],self.segs[0],self.data[1]))
            with self.assertRaisesRegex(ValueError,'origem_reset_divergente'):
                next(reader(self.origins[1],self.segs[0],self.data[0]))
    def test_pts_mismatch_refuses_before_first_frame(self):
        o=self.origins[0]
        self.reg[o]=replace(self.reg[o],bordas=tuple(replace(b,tick=b.tick+90) for b in self.reg[o].bordas))
        with self.assertRaisesRegex(ValueError,'pts_mismatch'):
            next(self.reader()(o,self.segs[0],self.data[0]))
    def test_extra_expected_frame_does_not_return_partial(self):
        o=self.origins[0]
        r=self.reg[o]; edges=r.bordas
        b=edges[-2]
        self.reg[o]=replace(r,bordas=edges[:-1]+(replace(b,tick=b.tick+4500,
                              instante_local=b.instante_local+timedelta(milliseconds=50)),edges[-1]))
        with self.assertRaisesRegex(ValueError,'incomplete'):
            next(self.reader()(o,self.segs[0],self.data[0]))
    def test_revocation_during_decode_not_resurrected(self):
        p=self.proof(); r=self.reader(p); decode=api._rubi_decode_frames
        def revoke(data,pulse):
            calls=0
            def guarded():
                nonlocal calls
                calls+=1
                if calls==3:self.state=replace(self.state,epoca_revisao=b'x'*32)
                pulse()
            return decode(data,guarded)
        with patch.object(api,'_rubi_decode_frames',side_effect=revoke):
            with self.assertRaisesRegex(ValueError,'trilha_encerrada'):
                next(r(self.origins[0],self.segs[0],self.data[0]))
        self.state=replace(self.state,epoca_revisao=b'v'*32)
        with self.assertRaisesRegex(ValueError,'trilha_encerrada'):
            next(r(self.origins[0],self.segs[0],self.data[0]))
    def test_actual_packet_failure_never_calls_decoder(self):
        with patch.object(api._segproc,'Popen',side_effect=AssertionError('codec launched')):
            with self.assertRaisesRegex(ValueError,'segment_bytes'):
                api._rubi_decode_frames(b'X'*752,lambda:None)

if __name__=='__main__': unittest.main()

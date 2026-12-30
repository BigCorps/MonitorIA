"""Native codec integration; only tiny artificial media."""
from dataclasses import replace
from datetime import timedelta
from hashlib import sha256
from unittest.mock import patch
import unittest
from montagem_arquivo import Amostra
from pts_reiniciado import decodificador_reiniciado
from sincronismo_variavel import registrar
import test_rubi_native_frames as fixture
api=fixture.api

class Montage(unittest.TestCase):
    def setUp(self):
        fixture.Native.setUpClass()
        self.fx=fixture.Native()
        self.fx.setUp()
        self.j=self.fx.segs[0].janela
        self.o=self.fx.origins
        self.active=True
        def live(o,j):
            return self.active and o in self.o and j==self.j
        self.live=live
        self.enc,self.dec=api.rubi_native_montage(allowed_origins=self.o,live=live,enabled=True)
        p=self.fx.proof()
        read=self.fx.reader(p)
        d=decodificador_reiniciado(p.sincronia,p.trechos,ler_quadros=read,conferir=p.conferir)
        self.samples=tuple(tuple(d(o,s,b)) for o,s,b in zip(self.o,self.fx.segs,self.fx.data))

    def test_both_real_ts_decoded_to_native_mp4_and_exact_reopen(self):
        outputs=[]
        for o,fs in zip(self.o,self.samples):
            b=self.enc(o,self.j,iter(fs))
            outputs.append(sha256(b).digest())
            self.assertIn(b'ftyp',b[:32])
            reopened=tuple(self.dec(o,self.j,b))
            self.assertEqual(reopened,fs)
            x,y=sha256(),sha256()
            for f in fs: registrar(x,f.inicio,f.fim,f.dados)
            for f in reopened: registrar(y,f.inicio,f.fim,f.dados)
            self.assertEqual(x.digest(),y.digest())
        self.assertNotEqual(*outputs)

    def test_scope_and_default_disabled(self):
        with self.assertRaisesRegex(ValueError,'disabled'):
            api.rubi_native_montage(allowed_origins=self.o,live=self.live)
        with patch.object(api,'_rubi_codec_pipe',side_effect=AssertionError('spawn')):
            with self.assertRaisesRegex(ValueError,'scope'):
                self.enc(replace(self.o[0],camera='other'),self.j,iter(self.samples[0]))

    def test_gap_or_too_short_boundary_rejected_before_encoding(self):
        fs=list(self.samples[0])
        with patch.object(api,'_rubi_codec_pipe',side_effect=AssertionError('spawn')):
            with self.assertRaisesRegex(ValueError,'boundary'):
                self.enc(self.o[0],self.j,iter(fs[1:]))
            with self.assertRaisesRegex(ValueError,'incomplete'):
                self.enc(self.o[0],self.j,iter(fs[:-1]))
            # Two neighboring boundaries changed, not a gap.
            edge=fs[0].inicio+timedelta(microseconds=999)
            fs[0]=replace(fs[0],fim=edge)
            fs[1]=replace(fs[1],inicio=edge)
            with self.assertRaisesRegex(ValueError,'duration'):
                self.enc(self.o[0],self.j,iter(fs))

    def test_variable_exact_both_sources_and_partial_edges(self):
        durations=(29731,105269,140000,114001,110999)
        for o,source in zip(self.o,self.samples):
            cursor=self.j.inicio
            expected=[]
            for f,duration in zip(source,durations,strict=True):
                edge=cursor+timedelta(microseconds=duration)
                expected.append(replace(f,inicio=cursor,fim=edge))
                cursor=edge
            self.assertEqual(cursor,self.j.fim)
            b=self.enc(o,self.j,iter(expected))
            self.assertEqual(api._rubi_fragment_durations(b,lambda:None),durations)
            self.assertEqual(tuple(self.dec(o,self.j,b)),tuple(expected))

    def test_single_sample_and_maximum_frame_count(self):
        o=self.o[0]
        q=replace(self.samples[0][0],fim=self.j.fim)
        self.assertEqual(tuple(self.dec(o,self.j,self.enc(o,self.j,iter([q])))),(q,))
        # 300 small frames over the exact same 500ms window.
        cursor=self.j.inicio; expected=[]
        for i in range(300):
            edge=cursor+timedelta(microseconds=1666+(i<200))
            data=b'P6\n16 16\n255\n'+bytes((i%256,33,22))*256
            expected.append(Amostra(cursor,edge,data))
            cursor=edge
        self.assertEqual(cursor,self.j.fim)
        self.assertEqual(tuple(self.dec(o,self.j,self.enc(o,self.j,iter(expected)))),tuple(expected))

    def test_fragment_offset_or_explicit_duration_corrupt_rejected(self):
        import struct
        fs=list(self.samples[0])
        edge=fs[0].fim+timedelta(milliseconds=2)
        fs[0]=replace(fs[0],fim=edge)
        fs[1]=replace(fs[1],inicio=edge)
        good=self.enc(self.o[0],self.j,iter(fs))
        # Modify the controlled fixture's actual fragment, not remote media.
        for field,offset in (('offset',12),('duration',20)):
            with self.subTest(field=field):
                body=bytearray(good)
                pos=body.index(b'trun')+offset
                self.assertGreater(struct.unpack_from('>I',body,pos)[0],0)
                struct.pack_into('>I',body,pos,0)
                with patch.object(api,'_rubi_codec_pipe',side_effect=AssertionError('spawn')):
                    with self.assertRaisesRegex(ValueError,'fragment'):
                        next(self.dec(self.o[0],self.j,bytes(body)))

    def test_live_revocation_and_reopen_corruption(self):
        b=self.enc(self.o[0],self.j,iter(self.samples[0]))
        # Truncate the final media payload: never return a partial result.
        with self.assertRaises((ValueError,OSError,api._segproc.SubprocessError)):
            next(self.dec(self.o[0],self.j,b[:len(b)//2]))
        original=api._rubi_codec_pipe
        def revoke(args,data,pulse,**kw):
            self.active=False
            return original(args,data,pulse,**kw)
        with patch.object(api,'_rubi_codec_pipe',side_effect=revoke):
            with self.assertRaisesRegex(ValueError,'revoked'):
                next(self.dec(self.o[0],self.j,b))
        self.active=True
        with self.assertRaisesRegex(ValueError,'revoked'):
            next(self.dec(self.o[0],self.j,b))

    def test_actual_session_callback_and_frame_reference_digest(self):
        # Use the existing real candidate montage pipeline (fiscal selection,
        # preservation guard, PTS decoder, full output reopen verification).
        import test_sessao_montagem as session_fixture
        from pts_arquivo import QuadroPTS, HZ
        f=session_fixture.Sessao()
        self.addCleanup(f.doCleanups)
        f.setUp()
        j=f.e.visita.janela
        origins=(f.sync.geral.origem,f.sync.caixa.origem)
        enc,dec=api.rubi_native_montage(allowed_origins=origins,
                live=lambda o,w:f.temporal and w==j and o in origins,enabled=True)
        sync=replace(f.sync,reabrir=dec)
        def source(o,s,b):
            t=f.ts[0 if o.camera=="g" else 1]
            cursor=t.primeiro
            for n in range(160):
                # Alternate exact 90/110 ms, opposite phase per camera.
                ticks=(90 if (n+(o.camera=="g"))%2 else 110)*(HZ//1000)
                pixels=b'P6\n16 16\n255\n'+bytes((n,70 if o.camera=="g" else 180,31))*256
                yield QuadroPTS(cursor,ticks,pixels)
                cursor+=ticks
        se=f.sessao()
        m, bodies=f.montar(se,sincronia=sync,ler_quadros=source,codificar=enc)
        self.assertEqual(len(bodies),2)
        for o,body,refs in zip(origins,bodies,m.quadros,strict=True):
            samples=tuple(dec(o,j,body))
            self.assertEqual(len(samples),160)
            self.assertEqual([sha256(q.dados).digest() for q in samples],
                             [q.pixels_sha256 for q in refs])
        self.assertNotEqual(sha256(bodies[0]).digest(),sha256(bodies[1]).digest())

    def test_montage_refuses_reencoded_different_pixels(self):
        import test_sessao_montagem as session_fixture
        from pts_arquivo import QuadroPTS,HZ
        f=session_fixture.Sessao()
        self.addCleanup(f.doCleanups)
        f.setUp()
        j=f.e.visita.janela
        origins=(f.sync.geral.origem,f.sync.caixa.origem)
        enc,dec=api.rubi_native_montage(allowed_origins=origins,
               live=lambda o,w:f.temporal and w==j and o in origins,enabled=True)
        sync=replace(f.sync,reabrir=dec)
        def source(o,s,b):
            t=f.ts[0 if o.camera=="g" else 1]
            for n in range(160):
                yield QuadroPTS(t.primeiro+n*(HZ//10),HZ//10,
                       b'P6\n16 16\n255\n'+bytes((n,22,31))*256)
        def corrupt(o,w,samples):
            def changed():
                for i,q in enumerate(samples):
                    yield replace(q,dados=q.dados[:-1]+b'X') if i==0 else q
            return enc(o,w,changed())
        with self.assertRaisesRegex(ValueError,'linha_do_tempo_divergente'):
            f.montar(f.sessao(),sincronia=sync,ler_quadros=source,codificar=corrupt)

    def test_montage_refuses_valid_reencoded_changed_timing(self):
        import test_sessao_montagem as session_fixture
        from pts_arquivo import QuadroPTS,HZ
        f=session_fixture.Sessao()
        self.addCleanup(f.doCleanups)
        f.setUp()
        j=f.e.visita.janela
        origins=(f.sync.geral.origem,f.sync.caixa.origem)
        enc,dec=api.rubi_native_montage(allowed_origins=origins,
               live=lambda o,w:f.temporal and w==j and o in origins,enabled=True)
        sync=replace(f.sync,reabrir=dec)
        def source(o,s,b):
            t=f.ts[0 if o.camera=="g" else 1]
            for n in range(160):
                yield QuadroPTS(t.primeiro+n*(HZ//10),HZ//10,
                     b'P6\n16 16\n255\n'+bytes((n,22,31))*256)
        def corrupt(o,w,samples):
            fs=list(samples)
            edge=fs[0].fim+timedelta(milliseconds=1)
            fs[0]=replace(fs[0],fim=edge)
            fs[1]=replace(fs[1],inicio=edge)
            return enc(o,w,iter(fs))
        with self.assertRaisesRegex(ValueError,'linha_do_tempo_divergente'):
            f.montar(f.sessao(),sincronia=sync,ler_quadros=source,codificar=corrupt)

if __name__=='__main__': unittest.main()

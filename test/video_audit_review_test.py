import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from video_audit_manifest import blind_manifest, operation, SCOPE
from video_audit_review import Review, extract_frames, reconcile


class VisualReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source_dir = tempfile.TemporaryDirectory()
        cls.mp4 = Path(cls.source_dir.name) / "synthetic.mp4"
        subprocess.run([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=160x90:r=20:d=4",
            "-vf", "drawbox=x=4:y=10:w=68:h=64:t=2:c=gold,"
                   "drawbox=x=88:y=10:w=68:h=64:t=2:c=green,"
                   "drawbox=x=20:y=40:w=12:h=12:c=red:t=fill:enable='lt(t,2)',"
                   "drawbox=x=114:y=40:w=12:h=12:c=cyan:t=fill:enable='gte(t,2)'",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", str(cls.mp4),
        ], check=True)
        cls.mp4.chmod(0o600)
        cls.digest = hashlib.sha256(cls.mp4.read_bytes()).hexdigest()

    @classmethod
    def tearDownClass(cls):
        cls.source_dir.cleanup()

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.audit = str(uuid4())
        self.scope = {k: str(uuid4()) for k in SCOPE}
        base = dict(self.scope, kind="sale", zone_id=str(uuid4()), branch_code="1",
                    event_id=None, terminal_id="T12", sale_id="S1",
                    bytes=self.mp4.stat().st_size, sha256=self.digest, file_id=str(uuid4()),
                    starts_at="2026-12-16T06:00:00Z", ends_at="2026-12-16T06:00:04Z",
                    part_count=2, part_index=0)
        overlap = dict(base, file_id=str(uuid4()), part_index=1,
                       starts_at="2026-12-16T06:00:02Z", ends_at="2026-12-16T06:00:06Z")
        right = dict(base, file_id=str(uuid4()), terminal_id="T34", zone_id=str(uuid4()),
                     part_count=1)
        self.manifest = blind_manifest([base, overlap, right], "2026-12-16")
        self.review = self.open()
        self.keys = [operation(base), operation(right)]
        self.calls = []
        self.denied = False

    def open(self):
        return Review(self.root, self.audit, "codex", self.manifest)

    def api(self, tool, args):
        self.calls.append(args["action"])
        if args["action"] == "reuse":
            return {"files": [dict(file_id=args["file_id"], reused=True, sha256=self.digest)]}
        if args["action"] == "visual":
            if self.denied:
                raise RuntimeError("lost_connection")
            return {"files": [dict(visual_recorded=True, file_id=args["file_id"])]}
        if args["action"] == "fiscal":
            return {"files": [dict(file_id=args["file_id"], fiscal={"registered": 1})]}
        raise AssertionError("A operação deveria usar o cache existente")

    def seed_cache(self):
        path = self.review.run.joinpath(*(self.scope[k] for k in SCOPE))
        path.mkdir(parents=True, mode=0o700)
        for parent in (path.parent, path.parent.parent):
            parent.chmod(0o700)
        with (path / (self.digest + ".mp4")).open("wb") as target:
            target.write(self.mp4.read_bytes())
        target = path / (self.digest + ".mp4")
        target.chmod(0o600)
        target.with_suffix(".lock").touch(mode=0o600)
        return target

    def note(self, side, offset):
        return dict(sha256=self.digest, cobertura="suficiente", limitacao="",
                    terminal=dict(lado=side, referencia="Borda visível do balcão ao lado do leitor",
                                  offset_ms=offset),
                    registros=[dict(id="reg-1", acao="ensacado", offset_ms=offset,
                                    descricao="Um pacote segue para a sacola do terminal")])

    def test_full_and_dense_sampling_use_real_timestamps(self):
        item = self.review.groups[self.keys[0]][0]
        overview = json.loads(extract_frames(self.mp4, item, self.root).read_text())
        offsets = [f["offset_ms"] for f in overview["frames"]]
        self.assertEqual(offsets[:2], [0, 2000])
        self.assertEqual(offsets[-1], 3950)
        detail = json.loads(extract_frames(self.mp4, item, self.root,
                                          start_ms=1800, end_ms=2300, every_ms=100).read_text())
        self.assertEqual(detail["sha256"], self.digest)
        self.assertEqual(detail["frames"][0]["offset_ms"], 1800)
        self.assertTrue(any(row["offset_ms"] == 2000 for row in detail["frames"]))
        self.assertGreater(len(detail["frames"]), 4)

    def test_resumption_scope_blind_order_and_report(self):
        key, other = self.keys
        items = self.review.groups[key]
        original = unittest.mock.Mock(return_value={"classificacao": "divergência", "contagem_visual": 2})
        for rows in self.review.cases().values():
            self.assertNotIn("terminal_id", rows[0])
            self.assertNotIn("sale_id", rows[0])
        with self.assertRaises(PermissionError):
            self.review.context(key, original, self.api)
        self.assertEqual(self.calls, [])
        original.assert_not_called()
        path = self.seed_cache()
        file = items[0]["file_id"]
        self.denied = True
        with self.assertRaises(RuntimeError):
            self.review.save_visual(key, file, path, self.note("esquerda", 3000), self.api)
        self.denied = False
        review = self.open()
        self.assertTrue(review.resume_visual(key, file, self.api, None))
        self.assertEqual(self.calls, ["visual", "reuse", "visual"])
        review.save_visual(key, items[1]["file_id"], path, self.note("esquerda", 1000), self.api)
        with self.assertRaises(ValueError):
            review.save_visual(key, file, path, self.note("direita", 3000), self.api)
        right = review.groups[other][0]
        review.save_visual(other, right["file_id"], path, self.note("direita", 3000), self.api)
        refs = [[i["file_id"], "reg-1"] for i in items]
        result = review.finalize_visual(key, [dict(id="p1", referencias=refs,
                                        justificativa="Mesma ação simultânea e mesma embalagem")],
                                        identity_complete=True, reason="Sobreposição verificada",
                                        terminal_required=True)
        self.assertEqual(result["contagem_visual"], 1)
        self.assertEqual(result["terminal_visual"], "esquerda")
        rows = result["produtos"][0]["observacoes"]
        self.assertEqual(rows[0]["evidencia"]["horario_estimado"], rows[1]["evidencia"]["horario_estimado"])
        review.finalize_visual(other, [dict(id="p1", referencias=[[right["file_id"], "reg-1"]],
                                           justificativa="Única embalagem observada")],
                               identity_complete=True, reason="Balcão livre", terminal_required=True)
        self.assertEqual(review.context(key, original, self.api)["terminais_associados"], ["T12"])
        self.assertEqual(review.context(key, original, self.api)["fiscal"], {"registered": 1})
        self.assertEqual(self.calls.count("fiscal"), 1)
        original.assert_called_once()
        with self.assertRaisesRegex(ValueError, "terminal_mapping_required"):
            review.compare(key, "Análise corrigida", "O produto aparece nos dois trechos.")
        mapping = {"lado": "esquerda", "terminal_id": "T12", "fonte": "Placa sintética do caixa"}
        with self.assertRaisesRegex(ValueError, "terminal_mismatch"):
            review.compare(key, "Análise confirmada", "Terminal diferente.",
                           terminal_mapping=dict(mapping, terminal_id="T34"))
        comparison = review.compare(key, "Análise corrigida", "O produto aparece nos dois trechos.",
                                    terminal_mapping=mapping)
        self.assertTrue(comparison["terminal_corresponde"])
        cases = {x["id"]: x for x in self.open().report()["casos"]}
        self.assertEqual(cases[key]["original"]["contagem_visual"], 2)
        self.assertEqual(cases[key]["visual"]["contagem_visual"], 1)
        self.assertEqual(cases[other]["visual"]["terminal_visual"], "direita")
        self.assertEqual(cases[other]["comparacao"]["classificacao"], "Pendente de conclusão")

    def test_inconclusive_keeps_evidence_and_never_forces_count(self):
        key, other = self.keys
        path = self.seed_cache()
        items = self.review.groups[key]
        refs = []
        for i in items:
            file_id = i["file_id"]
            note = dict(self.note("inconclusivo", 1000), cobertura="parcial", limitacao="Encoberto")
            self.review.save_visual(key, file_id, path, note, self.api)
            refs.append([file_id, "reg-1"])
        self.review.mark_unavailable(other, "Arquivo fora da vigência")
        tracks = [dict(id="p1", referencias=refs, justificativa="Sem certeza da continuidade")]
        result = self.review.finalize_visual(key, tracks, identity_complete=False,
                                             reason="Produto encoberto", terminal_required=True)
        self.assertIsNone(result["contagem_visual"])
        self.assertEqual(result["terminal_visual"], "inconclusivo")
        self.review.context(key, lambda _: {"classificacao":"compatível"}, self.api)
        with self.assertRaises(ValueError):
            self.review.compare(key, "Análise confirmada", "Mesma quantidade")
        self.review.compare(key, "Evidência insuficiente", "Embalagens e caixa encobertos")
        self.assertEqual(self.review.report()["totais"]["classificacoes"], {"Evidência insuficiente": 2})

    def test_duplicate_binding_cannot_count_twice(self):
        key = self.keys[0]
        items = self.review.groups[key]
        notes = {i["file_id"]: self.note("esquerda", 1000) for i in items}
        ref = [items[0]["file_id"], "reg-1"]
        tracks = [dict(id=track_id, referencias=[ref], justificativa="Mesma embalagem")
                  for track_id in ("p1", "p2")]
        with self.assertRaises(ValueError):
            reconcile(items, notes, tracks, identity_complete=True, reason="Duplicado")
        self.assertIsNone(reconcile(items, notes, tracks[:1], identity_complete=True,
                                    reason="Referência sem vínculo")["contagem_visual"])


if __name__ == "__main__":
    unittest.main()

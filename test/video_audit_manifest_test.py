import io
import json
import sys
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from video_audit_client import rotating_session
from video_audit_manifest import (blind_manifest, canonical, collect, complement, fingerprint,
                                  operation, select_work, triage_counts, EXCLUDED)


class Selection(unittest.TestCase):
    def setUp(self):
        self.day = "2026-12-16"
        self.cam = {k: str(uuid4()) for k in ["organization_id", "site_id", "camera_id"]}
        self.event = dict(self.cam, kind="event", file_id=str(uuid4()), event_id=str(uuid4()),
                          sha256="a"*64, bytes=50, starts_at="2026-12-16T04:00:00+00:00",
                          ends_at="2026-12-16T04:10:00+00:00", analysis="hidden", fiscal="hidden")
        sale = dict(self.event, file_id=str(uuid4()), kind="sale", event_id=None, zone_id=str(uuid4()),
                    terminal_id="T", sale_id="S", branch_code="B", part_count=2, part_index=0)
        self.parts = [sale, dict(sale, part_index=1, file_id=str(uuid4()), sha256="b"*64)]
        self.rows = [self.event] + self.parts
        self.manifest = blind_manifest(self.rows, self.day)

    def test_blind_pilot_stable_and_complete(self):
        extra = [dict(self.event, organization_id=EXCLUDED),
                 dict(self.event, starts_at="2026-12-17T00:00:00-03:00", ends_at="2026-12-17T00:00:02-03:00")]
        self.assertEqual(self.manifest, blind_manifest(extra+self.rows[::-1], self.day))
        self.assertNotIn(b"hidden", canonical(self.manifest))
        plan = select_work(self.manifest, "pilot")
        self.assertEqual((len(plan["files"]), plan["distinct"], plan["expected_bytes"]), (3,2,100))
        def inventory(call,camera,kind,day):
            return [dict(r, valid_until="session", url="private") for r in self.rows if r["kind"] == kind]
        copy, matched = collect([(None,self.cam)], self.day, inventory, fingerprint(self.manifest))
        self.assertTrue(matched)
        self.assertEqual(self.manifest,copy)
        with self.assertRaises(ValueError):
            blind_manifest(self.rows+[dict(self.event, bytes=45)], self.day)

    def test_daily_final_only_new_proof_and_pending(self):
        sale, event = operation(self.parts[0]), operation(self.event)
        decisions = {event:dict(final="compatible", requires_review=True), sale:dict(final="possible_difference")}
        def daily(**kw):
            return select_work(self.manifest,"daily",decisions,**kw)
        self.assertEqual([r["part_index"] for r in daily()["files"]],[0,1])
        for state in ("adverse","requires_review","inconclusive","difference"):
            decisions[sale]["final"] = state
            self.assertEqual(len(daily()["files"]),2)
        self.assertEqual(daily(history={sale:[]})["files"],[])
        self.assertEqual(len(daily(pending=[event])["files"]),3)
        decisions[event]["new_indication_sha256"]="c"*64
        self.assertEqual(len(daily()["files"]),3)
        self.assertEqual(daily(history={sale:[],event:["c"*64]})["files"],[])
        self.assertEqual(select_work(self.manifest,"daily")["files"],[])
        self.assertEqual(triage_counts(self.manifest, {}, {})["pending"],2)
        self.assertEqual(triage_counts(self.manifest, {event:dict(final="routine"),sale:dict(final="difference")},
                                      {event:True,sale:False}),dict(tp=0,fp=1,fn=1,tn=0,pending=0))

    def test_gaps_and_complement(self):
        partial = blind_manifest(self.rows[:-1],self.day)
        self.assertEqual(select_work(partial,"pilot")["pending"],[operation(self.parts[0])])
        with self.assertRaises(ValueError):
            complement(self.event,self.parts[0]," ")
        with self.assertRaises(ValueError):
            complement(self.event,dict(self.parts[0],site_id=str(uuid4())),"zona oculta")
        self.assertEqual(complement(self.event,self.parts[0],"zona oculta")["related_to"],self.event["file_id"])

    def test_private_vault_rotation(self):
        source = dict(resource="https://monitoria.cam/mcp/auditoria", client_id="audit-agent-0123456789",
                      expires_at=0,refresh_token="vr_"+"a"*43, access_token="va_"+"b"*43)
        def session():
            return rotating_session(source["client_id"],"s"*45,lambda:nullcontext(source),clock=lambda:100)
        new = dict(token_type="Bearer", scope="video_audit.read", expires_in=3600,
                   refresh_token="vr_"+"c"*43,access_token="va_"+"d"*43)
        with patch("video_audit_client.urllib.request.build_opener") as opener, patch("video_audit_client.mcp_session") as make:
            opener.return_value.open.return_value = io.BytesIO(json.dumps(new).encode())
            call = session()
            call("get_evidence",{})
            call("get_evidence",{})
            make.assert_called_once_with(new["access_token"])
            self.assertEqual(source["refresh_token"],new["refresh_token"])
            source["expires_at"]=0
            opener.return_value.open.side_effect = RuntimeError("transport")
            for _ in range(2):
                with self.assertRaises(PermissionError):
                    call("get_evidence",{})
            self.assertEqual(opener.return_value.open.call_count,2)


if __name__ == "__main__":
    unittest.main()

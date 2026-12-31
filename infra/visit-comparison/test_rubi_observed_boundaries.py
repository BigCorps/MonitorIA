"""Targeted integration of the real observer's read-only ledger and boundary
adapter. Artificial rows only, no detector, video, network or production."""
import json
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

import observer as o

T=1780000000
H="a"*64

def zone(id,kind,y1,y2):
    return dict(id=id,zone_type=kind,polygon=[dict(x=x,y=y) for x,y in
      ((.3,y1),(.7,y1),(.7,y2),(.3,y2))])

PROFILE=dict(organizationId="org",cameraId="wide",zones=[
    zone("out","general",.1,.34),zone("door","entry",.34,.5),zone("aisle","general",.5,.9)])
def frame(i,y):
    return dict(frameId=f"frame-{i}",frameDigest=f"{i+1:064x}",capturedAt=o.iso_utc(T+i),
      width=704,height=480,effectiveWidth=704,effectiveHeight=480,continuityReset=False,
      detections=[dict(**{"class":"person"},box=[.4,y-.1,.6,y],confidence=.92,
                       evidenceQuality="usable",limitations=[])])
class Tracker:
    def update(self,d):
        return [SimpleNamespace(id="one",observation=d[0])],False
class Access:
    @staticmethod
    def access_scope(p,_):
        return ({"door":p["zones"][1]["polygon"]},
                {"aisle":p["zones"][2]["polygon"]},[])
    @staticmethod
    def contains(point,poly):
        x,y=point
        return poly[0]["x"] <= x < poly[2]["x"] and poly[0]["y"] <= y < poly[2]["y"]
    @staticmethod
    def evidence_for_track(samples,scope,started_at):
        path=tuple(d["box"][3] < .5 for _,d in samples)
        mapping={(True,True,False,False):"enters",(False,False,True,True):"exits"}
        return ([dict(relationType=mapping[path])] if path in mapping else []),[]

class TestRoundtrip(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/"detector.sqlite"
        self.frames=[frame(i,y) for i,y in enumerate((.25,.27,.42,.44,.63,.65,.43,.42,.27,.25))]
        with closing(sqlite3.connect(self.path)) as db,db:
            db.executescript("""
              CREATE TABLE event_windows(org,camera,event,position,terminal,id,first_at,last_at);
              CREATE TABLE jobs(org,id,status);
              CREATE TABLE payloads(org,id,camera,event,context);
              CREATE TABLE outcomes(org,id,data);
            """)
            db.execute("INSERT INTO event_windows VALUES (?,?,?,?,?,?,?,?)",
                       ("org","wide","event",0,1,"job",o.iso_utc(T),o.iso_utc(T+9)))
            db.execute("INSERT INTO jobs VALUES (?,?,?)",("org","job","completed"))
            db.execute("INSERT INTO payloads VALUES (?,?,?,?,?)",("org","job","wide","event",json.dumps(dict(
               source="api",analysisType="deterministic",sessionId="session",rules={"zones":[
               dict(id=k,polygon=v) for k,v in o.geometry(PROFILE).items()]},coverageGaps=[]))))
            db.execute("INSERT INTO outcomes VALUES (?,?,?)",("org","job","{}"))
        self.replace_frames()
    def replace_frames(self):
        with closing(sqlite3.connect(self.path)) as db,db:
            db.execute("UPDATE outcomes SET data=?",(json.dumps(dict(
                  frames=self.frames,engine={"processingType":"real_pixels"},coverage={"gaps":[]},
                  status="completed",reason=None)),))
    def run_collect(self,authorize=lambda *args: True,profile=PROFILE,**kwargs):
        with closing(o.Observations(self.path,"org","wide")) as source:
            return o.collect_roundtrip(source,"event",profile,T-1,T+11,Tracker,Access,
               scope_digest=H,profile_revision=H,exterior="out",threshold="door",
               interiors=("aisle",),authorize=authorize,**kwargs)
    def test_same_read_only_event_two_directions_stable_pending(self):
        old=self.path.read_bytes()
        a=self.run_collect()
        self.assertEqual(a["state"],"review_only",a)
        self.assertEqual(a["entry"][0],"frame-2")
        self.assertEqual(a["exit"][0],"frame-7")
        self.assertEqual(a["observations"],10)
        self.assertRegex(a["candidateRef"],r"^[0-9a-f]{64}$")
        self.assertEqual(a["pairState"],"pending_civil_and_second_angle")
        self.assertEqual(a["quantityState"],"pending_independent_review")
        self.assertEqual(self.run_collect(),a)
        self.assertEqual(self.path.read_bytes(),old)
    def test_permission_revoked_before_handoff(self):
        calls=[]
        def permit(*args):
            calls.append(args)
            return len(calls)<3
        self.assertEqual(self.run_collect(authorize=permit),
                         dict(state="pending",reason="BOUNDARY_AUTHORIZATION"))
        self.assertIsNone(calls[0][-1])
        self.assertEqual(calls[1][-1],"session")
    def test_competing_person_does_not_become_visit(self):
        self.frames[4]["detections"]*=2
        self.replace_frames()
        self.assertEqual(self.run_collect()["reason"],"BOUNDARY_AMBIGUOUS")
    def test_replayed_frame_digest_rejected(self):
        self.frames[4]["frameDigest"]=self.frames[3]["frameDigest"]
        self.replace_frames()
        self.assertEqual(self.run_collect()["reason"],"BOUNDARY_ANCHOR")
    def test_incomplete_exit_not_closed(self):
        for f,y in zip(self.frames[6:],(.63,.65,.63,.65)):
            f["detections"][0]["box"]=[.4,y-.1,.6,y]
        self.replace_frames()
        self.assertEqual(self.run_collect()["reason"],"BOUNDARY_PARTIAL")
    def test_foreign_camera_before_read(self):
        p={**PROFILE,"cameraId":"other"}
        before=self.path.read_bytes()
        self.assertEqual(self.run_collect(profile=p)["reason"],"BOUNDARY_SCOPE")
        self.assertEqual(self.path.read_bytes(),before)
    def test_mixed_profile_rejected(self):
        p=json.loads(json.dumps(PROFILE))
        p["zones"][1]["polygon"][1]["x"]=.71
        self.assertEqual(self.run_collect(profile=p)["reason"],"PROFILE")

if __name__=="__main__":
    unittest.main()

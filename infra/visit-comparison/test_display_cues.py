"""Synthetic timelines and aggregate workload shapes. No customer media."""
import copy
import json
import unittest

from carry_tracks import carry_review
from display_cues import display_review, compare_review
from test_observer import Access, Tracker, T, frame, o, person, window


def rect(l, r, top=.30, bottom=.85):
    return [dict(x=x, y=y) for x,y in [(l,top), (r,top), (r,bottom), (l,bottom)]]


ZONES = dict(shelf=rect(.10,.4), cooler=rect(.60,.9), freezer=rect(.1,.38,.10,.29),
             aisle=rect(.40,.60), door=rect(.40,.60,.10,.30))


def walk(xs=(.50,.50,.43,.44,.43,.50,.50), step=.5):
    out = []
    for i,x in enumerate(xs):
        at = T+i*step
        f = frame(i, person(.70,x))
        f["capturedAt"] = o.iso_utc(at)
        out.append((at, f))
    return out


def review(seq, zones=ZONES, tracker=Tracker):
    return display_review(seq, zones, Access.contains, tracker)


class TestDisplay(unittest.TestCase):
    def test_no_object_evidence_required_or_invented(self):
        seq = walk()
        original = copy.deepcopy(seq)
        result = review(seq)
        self.assertEqual(result["state"], "review_only")
        self.assertIsNone(result["exit_units"])
        self.assertEqual(result["cues"], [
            dict(start=T, first=T+1, at=T+1, last=T+2, end=T+3, zone="shelf", support=3)])
        self.assertEqual(carry_review(seq,ZONES,Access.contains)["eligible"],0)
        self.assertEqual(seq, original)
        self.assertNotIn("frameId", json.dumps(result))
        self.assertNotIn("box", json.dumps(result))

    def test_symmetric_and_independent_cues(self):
        seq = walk([.5,.5,.44,.43,.43,.5,.5,.57,.56,.57,.5,.5])
        self.assertEqual([c["zone"] for c in review(seq)["cues"]], ["shelf","cooler"])
        self.assertEqual(review(seq[:5])["cues"],[])
        self.assertEqual(review(seq[5:])["cues"][0]["zone"],"cooler")
        self.assertEqual(review(walk([.50]*3+[.43]*3+[.50]*7,.25))["cues"][0]["end"],T+2)

    def test_freezer_zone_is_not_inferred_from_the_door(self):
        zones = dict(ZONES, shelf=rect(.10,.38,.10,.29), freezer=ZONES["shelf"])
        self.assertEqual(review(walk(),zones)["cues"][0]["zone"],"freezer")
        self.assertEqual(review(walk(),dict(zones,door=zones["aisle"]))["cues"],[])
        self.assertEqual(review(walk(),dict(zones,shelf=zones["freezer"]))["cues"],[])

    def test_no_static_occupancy_or_fleeting_or_unbounded_cue(self):
        for xs in ([.43]*10,[.50,.50,.43,.43,.50,.50],[.50,.50,.43,.43,.43,.50],
                   [.48,.48,.46,.46,.46,.48,.48],[.50,.50]+[.43]*40+[.50,.50]):
            self.assertEqual(review(walk(xs))["cues"],[])
        self.assertEqual(review(walk(step=.1))["cues"],[])
        seq=walk([.5]*7)
        for _, f in seq[2:5]:
            f["detections"][0]["box"][0]=.38
            f["detections"][0]["box"][2]=.62
        self.assertEqual(review(seq)["cues"],[])

    def test_detector_or_tracker_break_blocks_the_entire_sequence(self):
        for bad in (dict(continuityReset=True),dict(motion={"ratio":.6}),dict(motion={}),
                    dict(frameDigest=walk()[0][1]["frameDigest"]),dict(detections=[]),
                    dict(detections=[person(.70,.43,.64)]),dict(detections=[person(.70,.43,ambiguous=True)]),
                    dict(detections=[person(.70,.43,quality="poor")])):
            seq=walk()
            seq[3][1].update(bad)
            self.assertEqual(review(seq)["cues"],[])
        class Switch(Tracker):
            at=0
            def update(self,detections):
                self.at+=1
                active,extra=super().update(detections)
                active[0].id=str(int(self.at>=4))
                return active,extra
        self.assertEqual(review(walk(),tracker=Switch)["cues"],[])
        seq=walk()
        for i,(t,f) in enumerate(seq):
            if i>=3:
                seq[i]=(t+1,f)
        self.assertEqual(review(seq)["cues"],[])

    def test_multiple_people_retained_separately_even_at_low_confidence(self):
        seq=walk()
        for _,f in seq[3:5]:
            f["detections"].append(person(.7,.49,.1))
        result=review(seq)
        self.assertEqual(result["cues"],[])
        self.assertEqual(result["multi"],2)
        self.assertEqual(result["competing"],[dict(first=T+1.5,last=T+2)])

    def test_scope_ledger_anchors_and_order(self):
        for bad in (dict(ZONES, ignore=ZONES["aisle"]),dict(ZONES,cooler=[]),{}):
            with self.assertRaises(ValueError):
                review(walk(),bad)
        for seq in ([],walk()[::-1],walk()+[(T+4,frame(0))]):
            with self.assertRaises(ValueError):
                review(seq)
        p=dict(zones=[dict(id=k,polygon=v,zone_type="entry" if k=="door" else "general")
                      for k,v in ZONES.items()])
        frames=[f for _,f in walk()]
        a,b=window(frames[:4],terminal=0),window(frames[3:],pos=1)
        a[6]=b[6]=json.dumps([dict(id=k,polygon=v) for k,v in o.geometry(p).items()])
        self.assertEqual(review(o.frames_of([a,b],p,T,T+4)),review(walk()))
        b[7]='["gap"]'
        with self.assertRaisesRegex(o.Hold,"CAPTURE_GAP"):
            review(o.frames_of([a,b],p,T,T+4))

    def test_empty_result_explains_missing_input_without_allocating_goods(self):
        seq=walk()
        seq[0][1]["motion"]=None
        seq[1][1]["motion"]["ratio"]=.8
        seq[2][1]["detections"][0]["confidence"]=.4
        seq[3][1]["detections"]=[]
        seq[4][1]["detections"].append(person(.70,.46))
        seq[5][1]["frameDigest"]=seq[0][1]["frameDigest"]
        seq[6][1]["continuityReset"]=True
        r=review(seq)
        self.assertEqual(r["excluded"],dict(missing_motion=1,high_motion=1,quality=1,
            no_person_detected=1,multiple_people=1,repeat=1,reset=1))
        self.assertEqual(r["usable"],0)
        self.assertIsNone(r["exit_units"])

    def test_aggregate_shape_does_not_generate_evidence(self):
        # Only the six workload totals are historical. Invented stationary
        # positions, ordering and timing cannot estimate detection rates.
        counts = [0]*357 + [1]*1334 + [2]*262 + [3]*79
        self.assertEqual((len(counts),sum(counts)),(2032,2095))
        seq=[(T+i,frame(i,*(person(.70,.5) for _ in range(n)))) for i,n in enumerate(counts)]
        rows=[review(seq[i:i+100]) for i in range(0,len(seq),100)]
        self.assertTrue(all(r["samples"] == r["usable"]+sum(r["excluded"].values()) for r in rows))
        self.assertEqual(sum(row["multi"] for row in rows),341)
        self.assertEqual(sum(row["usable"] for row in rows),1334)
        self.assertTrue(all(not row["cues"] and row["exit_units"] is None for row in rows))


class TestProximityReview(unittest.TestCase):
    def review(self,seq,zones=ZONES):
        return display_review(seq,zones,Access.contains,Tracker,proximity=True)

    def test_clear_projected_approach_not_product_count(self):
        seq=walk()
        result=self.review(seq)
        self.assertEqual(result["state"],"review_only")
        self.assertIsNone(result["exit_units"])
        self.assertEqual([c["zone"] for c in result["cues"]],["shelf"])
        self.assertEqual(result["cues"][0]["basis"],"projected_proximity_review_only")
        self.assertEqual([c["zone"] for c in self.review(walk([.5,.5,.57,.56,.57,.5,.5]))["cues"]],["cooler"])

    def test_same_sequence_comparison(self):
        seq=walk()
        before=copy.deepcopy(seq)
        result=compare_review(iter(seq),ZONES,Access.contains,Tracker)
        self.assertEqual(result["strict"],review(seq))
        self.assertEqual(result["proximity"],self.review(seq))
        self.assertEqual(seq,before)

    def test_diagnostics_distinguish_far_near_and_incomplete_bounds(self):
        seq=walk([.43]*5)
        result=compare_review(seq,ZONES,Access.contains,Tracker,diagnostics=True)["proximity"]
        audit=result.pop("diagnostics")
        self.assertEqual(result,self.review(seq))
        self.assertEqual(result["cues"],[])
        self.assertEqual(audit["frames"],dict(far=0,shelf=5,cooler=0,freezer=0))
        self.assertEqual(audit["runs"],{"bounded":1})
        self.assertEqual(audit["boundaries"],{"event_start/event_end":1})
        self.assertEqual(audit["windows"],[dict(zone="shelf",start=T,end=T+2,support=5,
            basis="projected_proximity_window_only",left="event_start",right="event_end")])
        self.assertIsNone(result["exit_units"])

    def test_diagnostics_never_bridge_missing_or_multi(self):
        seq=walk([.43]*7)
        seq[3][1]["detections"].append(person(.70,.49))
        result=self.review(seq)
        checked=compare_review(seq,ZONES,Access.contains,Tracker,diagnostics=True)["proximity"]
        audit=checked.pop("diagnostics")
        self.assertEqual(checked,result)
        self.assertEqual(audit["runs"],{"bounded":2})
        self.assertEqual(audit["breaks"],{"multiple_people":1})
        self.assertEqual([w["end"]-w["start"] for w in audit["windows"]],[1,1])
        self.assertLess(audit["windows"][0]["end"],audit["windows"][1]["start"])
        self.assertEqual(audit["boundaries"],{"event_start/multiple_people":1,"multiple_people/event_end":1})
        seq=walk([.43]*7)
        for i,(t,f) in enumerate(seq):
            if i>=3:seq[i]=(t+1,f)
        a=compare_review(seq,ZONES,Access.contains,Tracker,diagnostics=True)["proximity"]["diagnostics"]
        self.assertEqual(a["breaks"],{"time_gap":1})
        self.assertEqual(len(a["windows"]),2)

    def test_diagnostics_for_short_long_and_complete_windows(self):
        for xs,expected in (([.43]*2,"short"),([.43]*43,"long")):
            a=compare_review(walk(xs),ZONES,Access.contains,Tracker,diagnostics=True)["proximity"]["diagnostics"]
            self.assertEqual(a["runs"],{expected:1})
            self.assertEqual(a["windows"],[])
        complete=compare_review(walk(),ZONES,Access.contains,Tracker,diagnostics=True)["proximity"]
        self.assertEqual(complete["diagnostics"]["boundaries"],{"far/far":1})
        self.assertEqual(complete["diagnostics"]["runs"],{"bounded":1})
        self.assertEqual(complete["diagnostics"]["rejections"],{})
        self.assertEqual(len(complete["cues"]),1)

    def test_diagnostics_explain_incomplete_support_without_lowering_rule(self):
        seq=walk([.50,.50,.43,.43,.50,.50])
        result=compare_review(seq,ZONES,Access.contains,Tracker,diagnostics=True)["proximity"]
        self.assertEqual(result["cues"],[])
        self.assertEqual(result["diagnostics"]["rejections"],{"near_samples":1})
        self.assertEqual(result["diagnostics"]["runs"],{"short":1})

    def test_tie_is_not_resolved(self):
        zones=dict(ZONES,shelf=rect(.10,.48),cooler=rect(.52,.90),aisle=rect(.48,.52))
        out=self.review(walk([.5]*7),zones)
        self.assertEqual(out["cues"],[])
        self.assertEqual(out["excluded"].get("ambiguous_proximity"),7)

    def test_bbox_size_change_is_not_motion_to_fixture(self):
        seq=walk([.5]*7)
        for _,f in seq[2:5]:
            f["detections"][0]["box"][0]=.20
            f["detections"][0]["box"][2]=.80
        self.assertEqual(self.review(seq)["cues"],[])

    def test_no_bridge_across_multiple_people_or_gap(self):
        seq=walk()
        seq[3][1]["detections"].append(person(.7,.49,.1))
        self.assertEqual(self.review(seq)["cues"],[])
        seq=walk()
        for i,(t,f) in enumerate(seq):
            if i>=3:seq[i]=(t+1.,f)
        self.assertEqual(self.review(seq)["cues"],[])

    def test_no_static_or_incomplete_visit(self):
        self.assertEqual(self.review(walk([.43]*10))["cues"],[])
        self.assertEqual(self.review(walk()[:5])["cues"],[])

if __name__=="__main__":
    unittest.main()

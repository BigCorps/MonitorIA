import unittest
from review_sampling import review_cases, observed_cadence

def w(event,zone,start,duration=2,indexed=True):
    return dict(event=event,zone=zone,start=start,end=start+duration,support=4,
                times=[start,start+duration/2,start+duration],indexed_both=indexed)

class TestReviewSampling(unittest.TestCase):
    def test_balanced_distinct_events_and_overlap(self):
        a=[w("a","shelf",10),w("b","freezer",20,4),w("c","cooler",30),
           w("b","freezer",40,2),w("d","freezer",50),w("e","freezer",21,2),
           w("f","shelf",80,10,False)]
        result=review_cases(a)
        self.assertEqual([c["zone"] for c in result],["shelf","cooler","freezer","freezer"])
        self.assertEqual({c["event"] for c in result},{"a","b","c","d"})
        self.assertEqual(review_cases(a,1),[a[0]])

    def test_rejects_invalid_cases_and_nonpositive_limits(self):
        for bad in (dict(w("a","shelf",1),times=[1,1,3]),
                    dict(w("a","shelf",1),duration=7),w("a","shelf",1,21),
                    w("a","aisle",1),dict(w("a","shelf",1),indexed_both=1)):
            with self.assertRaises(ValueError):review_cases([bad])
        for limit in (0,5,True):
            with self.assertRaises(ValueError):review_cases([],limit)
        self.assertEqual(review_cases([w("a","shelf",1,indexed=False)]),[])

    def test_observed_spacing_never_invents_missing_media(self):
        seq=[(t,None) for t in (10,10.5,11.75,13.75,16.75,21.75,28)]
        self.assertEqual(observed_cadence(seq),dict(ate_0_5=1,ate_1_25=1,ate_2=1,ate_3=1,ate_5=1,maior_5=1))
        with self.assertRaises(ValueError):observed_cadence([(2,None),(1,None)])

class TestReviewMask(unittest.TestCase):
    def test_union_uses_supporting_edges_not_bounding_box(self):
        from review_sampling import opaque_review_union
        def rect(x,y,u,v):
            return [dict(x=a,y=b) for a,b in ((x,y),(u,y),(u,v),(x,v))]
        a,b=rect(.1,.1,.3,.3),rect(.7,.7,.9,.9)
        formula=opaque_review_union((a,b[::-1]))
        self.assertIn("max(",formula)
        self.assertIn("lt(",formula)
        self.assertIn("gt(",formula)
        for broken in ([a,b],(a,a[0:2]),(a,[a[i] for i in (0,2,1,3)]),(a,a+[a[0]])):
            with self.assertRaises(ValueError):opaque_review_union(broken)

class TestFastReviewSampling(unittest.TestCase):
    def test_bounded_interior_retry(self):
        from review_sampling import sample_times
        case=w("a","freezer",10,4)
        self.assertEqual(sample_times(case),[10,12,14,11,13])
        self.assertTrue(all(10<=t<=14 for t in sample_times(case)))
        with self.assertRaises(ValueError):sample_times(dict(case,times=[9,12,14]))

    def test_ppm_exact_payload(self):
        from review_sampling import parse_review_ppm
        raw=b"P6\n2 2\n255\n"+b"x"*12
        self.assertEqual(tuple(parse_review_ppm(raw)[:2]),(2,2))
        for bad in (raw+b"x",raw[:-1],b"P6\n9999 2\n255\n"+b"x"*12,b"P6\n2 2\n254\n"+b"x"*12):
            with self.assertRaises(ValueError):parse_review_ppm(bad)

    def test_rgb_union_copies_only_strictly_inside_zones(self):
        from review_sampling import mask_review_rgb
        def rect(x,y,u,v):return [dict(x=a,y=b) for a,b in ((x,y),(u,y),(u,v),(x,v))]
        a,b=rect(.1,.1,.35,.35),rect(.65,.65,.9,.9)
        W=100;H=100;white=b"\xff"*(W*H*3)
        masked=mask_review_rgb(W,H,white,(a,b[::-1]))
        for j in range(H):
            for i in range(W):
                x,y=(i+.5)/W,(j+.5)/H
                expected=b"\xff"*3 if (.1<x<.35 and .1<y<.35) or (.65<x<.9 and .65<y<.9) else b"\0"*3
                self.assertEqual(masked[(j*W+i)*3:(j*W+i)*3+3],expected)
        one=mask_review_rgb(W,H,white,(a,))
        self.assertEqual(one[(75*W+75)*3:(75*W+75)*3+3],b"\0"*3)
        with self.assertRaises(ValueError):mask_review_rgb(W,H,white,([a[i] for i in (0,2,1,3)],))

class TestIndependentPhaseReview(unittest.TestCase):
    def test_not_paired_by_overlap_or_matching_ids(self):
        from review_sampling import independent_phase_cases
        def here(event,zone,start,indexed=True):
            row=w(event,zone,start,indexed=indexed)
            row["indexed_here"]=row.pop("indexed_both")
            return row
        general=[here("same","shelf",10),here("another","freezer",50),
                 here("not-indexed","cooler",70,False)]
        checkout=[here("same","checkout",100),here("overlap","checkout",10)]
        plan=independent_phase_cases(general,checkout)
        self.assertEqual(len(plan["general"]),2)
        self.assertEqual(len(plan["checkout"]),2)
        self.assertEqual(plan["association"],"unconfirmed")
        self.assertIsNone(plan["exit_units"])
        self.assertEqual(plan["state"],"review_only")
    def test_missing_checkout_does_not_erase_general(self):
        from review_sampling import independent_phase_cases
        case=w("a","shelf",10)
        case["indexed_here"]=case.pop("indexed_both")
        plan=independent_phase_cases([case],[])
        self.assertEqual(plan["general"],[case])
        self.assertEqual(plan["checkout"],[])
        self.assertIsNone(plan["exit_units"])
    def test_refuse_other_zone_and_old_dual_index_shape(self):
        from review_sampling import independent_phase_cases
        with self.assertRaises(ValueError):independent_phase_cases([w("a","shelf",10)],[])
        case=w("a","shelf",10);case["indexed_here"]=case.pop("indexed_both")
        with self.assertRaises(ValueError):independent_phase_cases([],[case])
        with self.assertRaises(ValueError):independent_phase_cases([],[],4)


class CheckoutPhaseTests(unittest.TestCase):
    def test_reuse_counter_observations_never_count_or_associate(self):
        from review_sampling import checkout_phase_candidate, independent_phase_cases
        report=dict(peak={"bottle":2},start=2,at=3,end=4,samples=5,distinct=9,edge=False,review=True)
        hits=[]
        def index(t):hits.append(t);return True
        candidate=checkout_phase_candidate("clip-a",100,8,report,index)
        self.assertEqual(hits,[102,103,104])
        self.assertNotIn("peak",candidate)
        result=independent_phase_cases([], [candidate])
        self.assertEqual(len(result["checkout"]),1)
        self.assertIsNone(result["exit_units"])
        self.assertEqual(result["association"],"unconfirmed")
    def test_weak_blank_edge_and_missing_index_are_not_zero(self):
        from review_sampling import checkout_phase_candidate
        report=dict(peak={"packet":1},start=2,at=3,end=4,samples=3,distinct=6,edge=False,review=True)
        for patch in ({"peak":None},{"edge":True},{"samples":2},{"at":4},{"distinct":2},{"end":30}):
            self.assertIsNone(checkout_phase_candidate("clip-a",100,8,{**report,**patch},lambda _:True))
        self.assertIsNone(checkout_phase_candidate("clip-a",100,8,report,lambda t:t!=103))


class BoardPhaseTests(unittest.TestCase):
    def test_board_regions_only_select_same_clip_without_count(self):
        from review_sampling import checkout_board_phase_candidates, independent_phase_cases
        report={"state":"review_only","exit_units":None,"payment":None,"distinct":30,
                "windows":[{"start":1,"at":1.5,"end":2,"samples":5,"regions":3,"review":True},
                           {"start":3,"at":3.5,"end":4,"samples":5,"regions":1,"review":True}]}
        pool=checkout_board_phase_candidates("v",100,10,report,lambda _:True)
        self.assertEqual(len(pool),2)
        self.assertNotIn("regions",pool[0])
        selection=independent_phase_cases([],pool)
        self.assertEqual(len(selection["checkout"]),1)
        self.assertIsNone(selection["exit_units"])
        self.assertEqual(selection["association"],"unconfirmed")
        self.assertEqual(checkout_board_phase_candidates("v",100,10,report,lambda _:False),[])
        with self.assertRaises(ValueError):
            checkout_board_phase_candidates("v",100,10,{**report,"exit_units":3},lambda _:True)

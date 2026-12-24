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

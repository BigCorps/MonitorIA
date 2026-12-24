import unittest
from carry_tracks import carry_review
from test_observer import Access, frame, person


def rect(l, r):
    return [dict(x=x, y=y) for x,y in [(l,.40), (r,.40), (r,.72), (l,.72)]]


ZONES = dict(shelf=rect(.15,.40), cooler=rect(.60,.8), freezer=rect(.8,.90),
             door=rect(.90,1), aisle=rect(.4,.6))


def review(sequence):
    return carry_review(sequence, ZONES, Access.contains)


def samples(xs):
    for i,x in enumerate(xs):
        obj = {"class": "bottle", "confidence": .80, "evidenceQuality": "usable",
               "box": [x-.015,.52,x+.015,.58]}
        yield i*.5,frame(i, person(.7,x), obj)


class TestCarry(unittest.TestCase):
    def test_routes(self):
        for xs, signal in [([.36,.39,.42,.45],"away_from_display"),
                           ([.44,.41,.37,.36],"toward_display"),
                           ([.65,.62,.57,.56,.64,.66],"back_at_display"),
                           ([.44,.41,.37,.36,.41,.43],"mixed_route")]:
            r = review(samples(xs))
            self.assertEqual(r["eligible"],len(xs))
            self.assertEqual([t["signal"] for t in r["tracks"]],[signal])
            self.assertNotIn("units",r)

    def test_split(self):
        for field, change in [("continuityReset",True), ("motion",{"ratio": .9}),
                              ("detections",[])]:
            s = list(samples([.35,.36,.37,.45,.46]))
            s[2][1][field] = change
            self.assertEqual(review(s)["tracks"],[])
        for alter in [{"class":"phone"},{"confidence":.5},{"limitations":["ambiguous_track"]},
                      {"box":[.1,.2,.2,.3]}, {"box":[True,0,1,1]}]:
            s = list(samples([.35,.36,.37,.45,.46]))
            s[2][1]["detections"][1].update(alter)
            self.assertEqual(review(s)["tracks"],[])

    def test_ambiguity_and_discontinuity(self):
        for extra in (person(.5), {"class":"cup"}):
            s = list(samples([.35,.36,.37,.45,.46]))
            s[2][1]["detections"].append(extra)
            self.assertEqual(review(s)["tracks"],[])
        self.assertFalse(review(samples([.31,.37,.39,.42,.38,.37]))["tracks"])
        self.assertFalse(review(samples([.38,.38,.4,.4]))["tracks"])
        s = list(samples([.35,.36,.47,.48]))
        self.assertFalse(review(s[:2]+[(t+3,f) for t,f in s[2:]])["tracks"])
        with self.assertRaises(ValueError):
            review(s+s)

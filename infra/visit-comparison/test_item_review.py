import unittest
from copy import deepcopy
import item_review as i
from test_observer import Access, rectangle, person, frame

REGION=rectangle('selection','general',.3,.7)['polygon']
SAMPLES=[(t,str(t)*64) for t in (1,2,3)]


def boxes(role='in_hand'):
    return [dict(frame=n,clear=True,confidence=.9,items=[
        dict(x=.42,y=.5,kind='packaged_item',context=role),
        dict(x=.51,y=.53,kind='bottle_or_can',context=role)]) for n in (1,2,3)]


class TestPeak(unittest.TestCase):
    def peak(self,data,s=SAMPLES,role='entrance'):
        return i.visible_peak(s,data,role,REGION,Access.contains)

    def test_distinct_support_never_adds_two_views(self):
        a=self.peak(boxes())
        b=self.peak(boxes('on_counter'),role='checkout')
        self.assertEqual((a['peak'],b['peak']), (2,2))
        self.assertEqual(i.side_by_side(a,b),
                         dict(in_hand=a,on_counter=b,units_at_exit=None,payment=None,state='review_only'))
        self.assertIsNone(i.side_by_side(a,None)['on_counter'])
        self.assertIsNone(self.peak(boxes('on_counter')))

    def test_identity_time_and_duplicate_frame(self):
        self.assertIsNone(self.peak(boxes(),[(t,'a'*64) for t in (1,2,3)]))
        self.assertIsNone(self.peak(boxes(),[(t,d) for t,(_,d) in zip([1,1.1,1.2],SAMPLES)]))
        d=boxes()
        d[2]['frame']=2
        self.assertIsNone(self.peak(d))

    def test_uncertain_empty_or_shadow_never_means_zero(self):
        for v in [dict(clear=False),dict(items=[]),dict(confidence=.79),dict(confidence=float('nan'))]:
            d=boxes()
            for row in d[:2]:
                row.update(v)
            self.assertIsNone(self.peak(d))

    def test_personal_outside_duplicate_and_inconsistent_category(self):
        for k,v in [('kind','phone'),('kind','handbag'),('x',.95),('x',True),('y',float('nan'))]:
            d=boxes()
            for row in d[:2]:
                row['items'][0][k]=v
            self.assertIsNone(self.peak(d))
        d=boxes()
        for row in d[:2]:
            row['items'][1]=deepcopy(row['items'][0])
        self.assertIsNone(self.peak(d))
        d=boxes()
        d[1]['items'][0]['kind']='produce'
        d[2]['clear']=False
        self.assertIsNone(self.peak(d))

    def test_locator_is_not_a_product_count(self):
        a=(1,frame(1,person(.6)))
        b=(2,frame(2,person(.6),person(.5)))
        c=(3,frame(3,person(.6,ambiguous=True)))
        e=frame(4,person(.6))
        e['continuityReset']=True
        self.assertEqual(i.item_instants([a,b,c,(4,e)], [REGION], REGION, Access.contains),
                         dict(display=1,door=1))
        self.assertFalse(i.item_instants([b,c], [REGION], REGION, Access.contains))

"""Synthetic geometry only, no video files or commercial data."""
import unittest

import numpy as np

from counter_shapes import inspect_counter


class ShapeTests(unittest.TestCase):
    zone = [{"x":x, "y":y} for x,y in [(.1,.1),(.8,.1),(.8,.9),(.1,.9)]]

    def picture(self, n=0, pos=(), tags=()):
        frame = np.zeros((480,704,3), dtype=np.uint8)
        frame[100,100] = n
        for x,y in pos:
            frame[y:y+16,x:x+15] = (12,199,207)
        for x,y in tags:
            frame[y:y+51,x:x+16] = (170,42,52)
        return frame

    def test_blank_is_unknown(self):
        x = inspect_counter([(0, self.picture()), (1,self.picture(3))], self.zone)
        self.assertIsNone(x["peak"])

    def test_static_and_duplicates(self):
        a = self.picture(pos=[(160,160)])
        b = a.copy()
        b[11,11] = 200
        r = inspect_counter([(0,a),(.5,b),(1,self.picture(2)),(2,self.picture(3))], self.zone)
        self.assertIsNone(r["peak"])
        self.assertEqual(r["distinct"],3)
        r = inspect_counter([(i,self.picture(i,pos=[(160,160)])) for i in range(8)], self.zone)
        self.assertIsNone(r["peak"])

    def test_fixture_stays_when_product_appears(self):
        frames = [(i/2, self.picture(i, [(160,160)], [(440,220)] if 2 <= i < 7 else []))
                  for i in range(12)]
        self.assertEqual(inspect_counter(frames, self.zone)["peak"], {"packet":1})

    def test_distinct_markers(self):
        r = inspect_counter([(i/2,self.picture(i, pos=[(200,250),(440,160),(670,230)],
                                                    tags=[(491,330)])) for i in range(5)] +
                            [(3,self.picture(5)), (4,self.picture(6))], self.zone)
        self.assertEqual(r["peak"], {"bottle":2,"packet":1})
        self.assertTrue(r["cleared"])
        self.assertTrue(r["review"])

    def test_no_count_across_camera_gap(self):
        r = inspect_counter([(0,self.picture(1,[(160,160)])), (2,self.picture(2,[(160,160)])),
                             (3,self.picture()), (4,self.picture(1))], self.zone)
        self.assertIsNone(r["peak"])

    def test_format(self):
        with self.assertRaises(ValueError):
            inspect_counter([(0,self.picture()[:200,:200])], self.zone)
        with self.assertRaises(ValueError):
            inspect_counter([(2,self.picture()),(1,self.picture())], self.zone)
        with self.assertRaises(ValueError):
            inspect_counter([(0,self.picture())], [])


if __name__ == "__main__":
    unittest.main()

"""Synthetic test images only, no sales or recordings required."""
import unittest

import numpy as np

from freezer_cues import FreezerProbe, inspect_freezer


class FreezerTests(unittest.TestCase):
    zone = [{"x":x, "y":y} for x, y in [(.15,.1),(.6,.1),(.6,.92),(.15,.92)]]

    @staticmethod
    def image(i, position, bg=155):
        frame = np.full((480,704,3), bg, dtype=np.uint8)
        frame[90,130] = i
        if position:
            x, y = position
            frame[y-20:y+20,x-26:x+26] = (35, 34, 24)
            frame[y-12:y+12,x-9:x+9] = (152, 20, 21)
        return frame

    def stream(self, moved=True, returned=False, flash=False, fixed=False, gap=False):
        rest = (252, 220)
        poses = [rest]*5 + ([(255,252)] if moved else []) + [None]*9
        if returned:
            poses += [rest]
        for i, p in enumerate(poses):
            yield i*.25+(1 if gap and i>=5 else 0), self.image(
                0 if fixed else i, p, 230 if flash and p is None else 155)

    def test_local_displacement(self):
        p = FreezerProbe(self.zone)
        for sec, frame in self.stream():
            p.feed(sec, frame)
        self.assertIs(p.result()["removed"], True)
        self.assertTrue(p.result()["review"])
        self.assertEqual(p.result()["samples"], 5)

    def test_absence_alone_never_proves_removal(self):
        for variant in ({"moved":False},{"returned":True},{"flash":True},
                        {"fixed":True},{"gap":True}):
            with self.subTest(**variant):
                self.assertIsNone(inspect_freezer(self.stream(**variant), self.zone)["removed"])

    def test_mask_and_missing(self):
        zone = [{"x":x, "y":y} for x,y in [(.72,.4),(.91,.4),(.8,.9)]]
        self.assertIsNone(inspect_freezer(self.stream(), zone)["removed"])
        self.assertIsNone(inspect_freezer([], zone)["removed"])


if __name__ == '__main__':
    unittest.main()

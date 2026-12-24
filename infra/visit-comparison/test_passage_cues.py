"""Synthetic tests for the non-fiscal passage cue."""
import unittest

import numpy as np

from passage_cues import PassageProbe


def band(y1, y2):
    return [{"x": x, "y": y} for x, y in ((.1, y1), (.8, y1), (.8, y2), (.1, y2))]


def frame(x, y=280, field=(215, 196, 157), green=(91, 130, 86), second=False):
    rgb = np.zeros((480, 704, 3), np.uint8)
    if x is not None:
        for pos in ([x, x+155] if second else [x]):
            rgb[y-17:y+17, pos-16:pos+16] = field
            rgb[y-3:y+3, pos-4:pos+4] = green
    return rgb


class PassageTests(unittest.TestCase):
    def probe(self, path, delta=.25, **kwargs):
        p = PassageProbe(band(.2, .55), band(.55, .8))
        for i, x in enumerate(path):
            p.feed(delta*i, frame(x, **kwargs))
        return p.result()

    def test_review_only_on_a_consistent_track(self):
        for y in (200, 264, 330):
            self.assertEqual(self.probe([150, 182, 220], y=y),
                             dict(kind="moving_green_detail", start=0, at=.25, end=.5,
                                  samples=3, review=True, region="approach" if y<264 else "passage"))

    def test_mask_color_and_timing(self):
        for kwargs in [dict(y=420), dict(field=(180, 205, 225)),
                       dict(green=(128, 130, 121)), dict(field=(50, 45, 38)),
                       dict(second=True), dict(delta=.75), dict(delta=.03)]:
            with self.subTest(kwargs=kwargs):
                self.assertIsNone(self.probe([150, 182, 220], **kwargs))

    def test_abstain_from_matching_repeats_gaps_and_multiple_tracks(self):
        paths = [[], [150, 180], [150]*10, [150, 180, 180, 220],
                 [150, 180, None, 220], [150, 185, 160], [150, 250, 260],
                 [150, 182, 220, None, 350, 380, 420]]
        for path in paths:
            with self.subTest(path=path):
                self.assertIsNone(self.probe(path))

    def test_reject_unsupported_input(self):
        p = PassageProbe(band(.2, .55), band(.55, .8))
        p.feed(.1, frame(180))
        for sec, rgb in [(.1, frame(195)), (.2, frame(200)[:300]),
                         (.3, frame(220).astype(float)), (float("nan"), frame(180))]:
            with self.assertRaises(ValueError):
                p.feed(sec, rgb)


if __name__ == "__main__":
    unittest.main()

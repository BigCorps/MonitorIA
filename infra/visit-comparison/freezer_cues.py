"""A separate, non-fiscal cue for an object lifted from a freezer surface.

An overhead surface can be used as temporary support. Movement here does not
prove stock removal, ownership, destination, or even an additional unit.
"""
import hashlib
import math
from collections import deque

import numpy as np

from counter_shapes import _components, _crop


def _patch(x, y):
    return np.s_[y-21:y+21, x-27:x+27]


def _labels(rgb, mask):
    r, g, b = rgb.astype(np.int16).transpose(2, 0, 1)
    red = (r > 75) & (r-g > 59) & (r-b > 35) & (r > 2*g) & (2*r > 3*b)
    dark = (r+g+b < 232) & mask
    hits = []
    for x, y, w, h, density in _components(red, (5, 5)):
        if not (12 < w < 44 and 15 < h < 48 and .35 < w/h < 1.65 and density > .45):
            continue
        u, v = x+w//2, y+h//2
        if not (27 <= u <= rgb.shape[1]-27 and 21 <= v <= rgb.shape[0]-21):
            continue
        roi = _patch(u, v)
        if not mask[roi].all() or dark[roi].mean() < .35:
            continue
        # Dark shoulders on opposite sides distinguish a wraparound label
        # from printed marks on a bright background.
        flanks = [dark[v+dy-9:v+dy+9, u+dx-8:u+dx+8].mean()
                  for dx, dy in ((-17, -9), (17, 9))]
        if min(flanks) >= .45:
            hits.append((u, v))
    return hits, dark


class FreezerProbe:
    """Bounded streaming observation for one profile, clip and 704x480 angle."""

    def __init__(self, polygon):
        _, self.left, self.top, self.mask = _crop(polygon)
        self.area = int(self.mask.sum())
        self.prev = -1.0
        self.recent = deque(maxlen=64)
        self.blocked = False
        self._reset()

    def _reset(self):
        self.anchor = self.start = self.moved = self.gone = self.done = None
        self.samples = 0

    def _begin(self, sec, pos, rgb):
        self.anchor = pos
        self.start = self.last = sec
        self.base = float(rgb[_patch(*pos)].mean())
        self.background = float(rgb.sum())/(3*self.area)
        self.samples = 1

    def feed(self, sec, rgb):
        if not (math.isfinite(sec) and sec >= 0 and sec > self.prev):
            raise ValueError("invalid_time")
        if rgb.shape != (480, 704, 3) or rgb.dtype != np.uint8:
            raise ValueError("unsupported_overhead_raster")
        if self.blocked:
            return
        h, w = self.mask.shape
        roi = rgb[self.top:self.top+h, self.left:self.left+w].copy()
        roi[~self.mask] = 0
        fingerprint = hashlib.sha256(roi).digest()
        if fingerprint in self.recent:
            return
        self.recent.append(fingerprint)
        if self.prev >= 0 and sec-self.prev > .55 and self.done is None:
            self._reset()
        self.prev = sec
        hits, dark = _labels(roi, self.mask)
        if self.done is not None:
            # Reappearance or a second episode makes one-cue attribution unsafe.
            if hits:
                self.blocked = True
            return
        if len(hits) > 1:
            self.blocked = True
            return
        if hits:
            pos = hits[0]
            if self.anchor is None:
                self._begin(sec, pos, roi)
                return
            dist = math.dist(pos, self.anchor)
            if dist <= 8 and self.moved is None:
                self.last = sec
                self.samples += 1
            elif (self.samples >= 3 and self.last-self.start >= .5
                  and 12 <= dist <= 70 and sec-self.last <= .55):
                self.moved = sec
            else:
                self._reset()
                self._begin(sec, pos, roi)
            return
        if self.moved is None:
            self._reset()
            return
        patch = _patch(*self.anchor)
        # Require a sustained brightening at the original location and
        # reject exposure jumps in the surrounding area.
        if (dark[patch].mean() > .12 or roi[patch].mean() - self.base < 25
                or abs(roi.sum()/(3*self.area) - self.background) > 18):
            self._reset()
            return
        if self.gone is None:
            self.gone = sec
        if sec-self.gone >= 1:
            self.done = sec

    def result(self):
        if self.blocked or self.done is None:
            return dict(removed=None, at=None, start=None, end=None,
                        samples=0, review=True)
        return dict(removed=True, at=self.moved, start=self.start, end=self.done,
                    samples=self.samples, review=True)


def inspect_freezer(frames, polygon):
    probe = FreezerProbe(polygon)
    for sec, rgb in frames:
        probe.feed(sec, rgb)
    return probe.result()

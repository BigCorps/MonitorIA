"""Non-fiscal observation of a moving green detail beside a light surface.

Calibrated for a 704x480 overhead view at 4 fps. This can be clothing, an
accessory or a graphic. A cue only localizes frames for review. No item count,
person association, product identity or direction through the door is inferred.
"""
import hashlib
import math
from collections import deque

import numpy as np
from scipy import ndimage

from counter_shapes import _crop


def _mask(approach, passage):
    combined = np.zeros((480, 704), dtype=bool)
    labels = np.zeros(combined.shape, np.uint8)
    for flag, zone in enumerate((approach, passage), 1):
        _, x, y, mask = _crop(zone)
        h, w = mask.shape
        combined[y:y+h, x:x+w] |= mask
        labels[y:y+h, x:x+w] |= flag*mask.astype(np.uint8)
    span = ndimage.find_objects(combined.astype(np.uint8))[0]
    return span, combined[span], labels[span]


def _candidates(rgb, mask):
    r, g, b = rgb.astype(np.int16).transpose(2, 0, 1)
    green = (g > r) & (g-b > 8) & (g > 32) & (g < 167) & mask
    if green.sum() < 8:
        return []
    light = (r > 150) & (g > 142) & (b > 100) & (abs(g-b) < 70) & mask
    lab, n = ndimage.label(green)
    if n > 300:
        return []
    out = []
    for i, (sy, sx) in enumerate(ndimage.find_objects(lab), 1):
        w, h = sx.stop-sx.start, sy.stop-sy.start
        if not (2 <= w <= 20 and 2 <= h <= 22 and w*h >= 8):
            continue
        pixels = lab[sy, sx] == i
        if pixels.sum() < 8 or pixels.mean() < .33:
            continue
        x, y = sx.start+w//2, sy.start+h//2
        patch = np.s_[max(0,y-20):y+20, max(0,x-20):x+20]
        # Light field and local contrast, with no unmasked surroundings.
        pale = light[patch]
        if pale.sum() < 400 or mask[patch].sum() < 1120:
            continue
        if g[patch][pale].mean() - g[sy, sx][pixels].mean() < 48:
            continue
        # Reject cold luminous patches (e.g. phone screens). Require a
        # chromatic mark against a warm, pale field, not a neutral shadow.
        if (g[patch][pale] - b[patch][pale]).mean() < 15:
            continue
        if (g[sy, sx][pixels] - r[sy, sx][pixels]).mean() < 6:
            continue
        out.append((x, y))
    return out


class PassageProbe:
    """One short track per clip. Competing tracks or ambiguous frames abstain."""

    def __init__(self, approach, passage):
        self.span, self.mask, self.labels = _mask(approach, passage)
        self.recent = deque(maxlen=32)
        self.track = deque(maxlen=6)
        self.prev = -1.0
        self.done = None
        self.blocked = False

    def feed(self, sec, rgb):
        if not (math.isfinite(sec) and sec >= 0 and sec > self.prev):
            raise ValueError("invalid_time")
        if rgb.shape != (480, 704, 3) or rgb.dtype != np.uint8:
            raise ValueError("unsupported_overhead_raster")
        self.prev = sec
        if self.blocked:
            return
        roi = rgb[self.span].copy()
        roi[~self.mask] = 0
        digest = hashlib.sha256(roi).digest()
        if digest in self.recent:
            self.track.clear()
            return
        self.recent.append(digest)
        hits = _candidates(roi, self.mask)
        if not hits or len(hits) > 6 or any(math.dist(a, b) > 24 for a in hits for b in hits):
            self.track.clear()
            return
        pos = tuple(sum(v)/len(hits) for v in zip(*hits))
        if self.track:
            last, prev = self.track[-1]
            if not (.19 <= sec-last <= .31 and 7 <= math.dist(prev, pos) <= 65):
                self.track.clear()
        self.track.append((sec, pos))
        if len(self.track) < 3:
            return
        start, origin = self.track[0]
        dist = math.dist(origin, pos)
        travel = sum(math.dist(a[1], b[1]) for a, b in zip(self.track, list(self.track)[1:]))
        if dist < max(36, .9*travel):
            return
        if self.done and start > self.done["end"]:
            self.blocked = True
            return
        seen = 0
        for _, (x, y) in self.track:
            zone = int(self.labels[round(y), round(x)])
            if not zone:
                self.track.clear()
                return
            seen |= zone
        region = {1: "approach", 2: "passage", 3: "both"}[seen]
        self.done = dict(region=region, kind="moving_green_detail", start=start,
                         at=self.track[len(self.track)//2][0], end=sec,
                         samples=len(self.track), review=True)

    def result(self):
        return None if self.blocked else self.done

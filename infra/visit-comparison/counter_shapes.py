"""Color/shape hints from an overhead checkout. This is not an item classifier.

The geometry bands are calibrated for the 704x480 overhead replay and depend on
the pixel scale, perspective and lighting. No sales, customer IDs, time anchors,
filenames, camera IDs or expected basket sizes participate in this module.
"""
from __future__ import annotations

import hashlib
import math
from collections import Counter

import numpy as np
from scipy import ndimage


def _inside(x, y, polygon):
    odd = False
    for (ax, ay), (bx, by) in zip(polygon, polygon[1:] + polygon[:1]):
        if (ay > y) != (by > y) and x < ax + (bx - ax) * (y - ay) / (by - ay):
            odd = not odd
    return odd


def _crop(polygon):
    if not 3 <= len(polygon) <= 64:
        raise ValueError("invalid_counter")
    poly = [(p["x"] * 704, p["y"] * 480) for p in polygon]
    if not all(0 <= x <= 704 and 0 <= y <= 480 for x, y in poly):
        raise ValueError("invalid_counter")
    l = max(0, int(min(x for x, _ in poly)) - 10)
    t = max(0, int(min(y for _, y in poly)) - 10)
    r = min(704, math.ceil(max(x for x, _ in poly)) + 10)
    b = min(480, math.ceil(max(y for _, y in poly)) + 10)
    yy, xx = np.ogrid[t:b, l:r]
    mask = np.zeros((b-t, r-l), dtype=bool)
    for (ax, ay), (bx, by) in zip(poly, poly[1:] + poly[:1]):
        if by != ay:
            mask ^= ((ay > yy) != (by > yy)) & (xx < ax + (bx-ax) * (yy-ay) / (by-ay))
    if not mask.any():
        raise ValueError("empty_counter")
    return poly, l, t, mask


def _components(mask, kernel):
    closed = ndimage.maximum_filter(mask, kernel, mode="constant")
    closed = ndimage.minimum_filter(closed, kernel, mode="constant")
    label, _ = ndimage.label(closed)
    for j, (sy, sx) in enumerate(ndimage.find_objects(label), 1):
        w, h = sx.stop - sx.start, sy.stop - sy.start
        if w * h >= 65:
            yield sx.start, sy.start, w, h, (label[sy, sx] == j).mean()


def _shapes(frame, poly, left, top, mask):
    r, g, b = frame.astype(np.int16).transpose(2, 0, 1)
    cyan = (b > 135) & (g > 135) & (b-r > 56) & (g-r > 55) & (abs(b-g) < 50)
    gold = (r > 84) & (g > 82) & (g-b > 26) & (r-b > 28) & (r-g < 54) & (g-r < 31)
    red = (r > 74) & (5*r > 6*g) & (100*r > 127*b) & (r-g > 34)
    bright = (r > 223) & (g > 104)
    out = []
    for k, target, close, erode in [
        ("cylindrical", gold, (6, 5), 2), ("bottle", cyan, (4, 4), 2),
        ("packet", red, (9, 6), 1), ("wrapper", bright, (7, 7), 4)
    ]:
        if erode > 1:
            target = ndimage.minimum_filter(target, erode, mode="constant")
        for x, y, w, h, d in _components(target, close):
            xx, yy = left + x + w/2, top + y + h/2
            if not _inside(xx, yy, poly):
                continue
            side = not mask[y:y+h, max(0,x-2):x+w+2].all()
            if k == "packet":
                if side or not (7 <= w <= 36 and 43 <= h <= 109 and h > 2.4*w and d > .38):
                    continue
            elif k == "wrapper":
                if not (22 <= w <= 68 and 53 <= h <= 113 and h > 1.15*w and d > .50):
                    continue
                if (b[y:y+h, x:x+w] < 140).mean() < .33:
                    continue
            elif k == "bottle":
                if not (9 <= w <= 21 and 11 <= h <= 24 and .60 < w/h < 1.27 and d > .6):
                    continue
            else:
                # A clipped metal lid is always marked partial for manual review.
                if not (14 <= w <= 27 and 15 <= h <= 29 and .55 < w/h < 1.27 and d > .60):
                    if not (side and 6 <= w <= 14 and 16 <= h <= 26 and .28 < w/h < .68 and d > .65):
                        continue
                if red[max(0,y-4):y+h+4, max(0,x-4):x+w+4].mean() > .18:
                    continue
            if not any(math.dist((xx, yy), prev[1:3]) < 12 for prev in out):
                out.append(("packet" if k == "wrapper" else k, xx, yy, side))
    return out


def _stable(group, frame):
    # Each marker must stay by a same-kind marker in the other frame.
    if len(group) != len(frame):
        return False
    remaining = list(group)
    for kind, x, y, _ in frame:
        near = [p for p in remaining if p[0] == kind]
        if not near:
            return False
        best = min(near, key=lambda p: math.dist((x, y), p[1:3]))
        if math.dist((x, y), best[1:3]) > 10:
            return False
        remaining.remove(best)
    return True


def _disappeared(blank, after):
    # Confirm a continuous interval of missing cues using frame sequence IDs.
    begin = last = seq = None
    for i, sec in blank:
        if sec <= after:
            continue
        if last is None or sec-last > 1.1 or i != seq+1:
            begin = sec
        if sec-begin >= .5:
            return True
        last, seq = sec, i
    return False


def inspect_counter(frames, polygon):
    """Consume (seconds, RGB uint8 array) pairs from ONE authorized checkout clip.

    'peak' is a candidate simultaneous set; edge markers and occlusions may
    alter it. A blank interval is never an estimate of zero merchandise.
    'cleared' only denotes disappearance of these cues, not a sale or exit.
    """
    poly, l, t, mask = _crop(polygon)
    h, w = mask.shape
    seen = set()
    runs, run, blank, single, observations = [], [], [], [], []
    prev = -1.0
    for sec, rgb in frames:
        if not (math.isfinite(sec) and sec >= 0 and sec > prev):
            raise ValueError("invalid_time")
        if rgb.shape != (480, 704, 3) or rgb.dtype != np.uint8:
            raise ValueError("unsupported_overhead_raster")
        prev = sec
        roi = rgb[t:t+h, l:l+w].copy()
        roi[~mask] = 0
        fingerprint = hashlib.sha256(roi).digest()
        if fingerprint in seen:
            continue
        seen.add(fingerprint)
        hints = _shapes(roi, poly, l, t, mask)
        observations.append((sec, hints))

    # Ignore a persistent marker independently of its neighbors. A fixture
    # must not become an extra item when something moves beside it.
    def matches(a, b):
        return a[0] == b[0] and math.dist(a[1:3], b[1:3]) <= 10

    fixed = []
    if observations:
        for candidate in observations[0][1]:
            if (any(matches(candidate, h) for h in observations[-1][1]) and
                    sum(any(matches(candidate, h) for h in row) for _, row in observations)
                    >= .8 * len(observations)):
                fixed.append(candidate)
    for seq, (sec, row) in enumerate(observations):
        hints = [h for h in row if not any(matches(h, f) for f in fixed)]
        if not hints:
            blank.append((seq, sec))
            run = []
            continue
        single.append((sec, hints))
        if not run or sec-run[-1][0] > 1.1 or not _stable(run[0][1], hints):
            run = []
            runs.append(run)
        run.append((sec, hints))

    report = dict(peak=None, at=None, start=None, end=None, samples=0,
                  distinct=len(seen), cleared=False, edge=False, review=True)
    # Long-lived signs present on the first and last seconds can be equipment.
    groups = [g for g in runs if g[-1][0]-g[0][0] >= .5
              and (g[0][0] >= 1 or g[-1][0] <= prev-1)]
    if groups:
        def rank(g):
            return len(g[0][1]), g[-1][0]-g[0][0], len(g)
        g = max(groups, key=rank)
        at, markers = g[len(g)//2]
        report.update(peak=dict(Counter(p[0] for p in markers)), at=at,
                      start=g[0][0], end=g[-1][0], samples=len(g),
                      edge=any(p[3] for _, row in g for p in row),
                      cleared=_disappeared(blank, g[-1][0]))
    elif single:
        sec, hints = single[0]
        report.update(weak_at=sec, weak=dict(Counter(p[0] for p in hints)))
    return report


class BoardReviewProbe:
    """Optional, receipt-blind pointers for a verified light placement board.

    Requires three separately confirmed EMPTY reference frames from the same
    camera/raster/profile and an approved polygon. The caller verifies these
    prerequisites, coverage, and that the board is actually present. Reference
    similarity and light-surface checks are merely additional gates. This is a
    foreground region hypothesis, not an object classifier or product count.
    It neither changes inspect_counter nor introduces another decoder.
    """

    def __init__(self, empty_frames, polygon):
        if (not isinstance(empty_frames,(list,tuple)) or len(empty_frames)!=3
                or any(not isinstance(f,np.ndarray) or f.shape!=(480,704,3)
                       or f.dtype!=np.uint8 for f in empty_frames)):
            raise ValueError("board_reference")
        _,self.left,self.top,self.mask=_crop(polygon)
        self.height,self.width=self.mask.shape
        if self.mask.sum()>704*480*.20 or self.mask.sum()<400:
            raise ValueError("board_size")
        crops=[self._roi(f).astype(np.float32) for f in empty_frames]
        if len(set(hashlib.sha256(c[self.mask].tobytes()).digest() for c in crops))!=3:
            raise ValueError("board_reference_repeated")
        self.ref=np.median(np.stack(crops),axis=0)
        if any(np.quantile(np.max(np.abs(c-self.ref),axis=2)[self.mask],.95)>35 for c in crops):
            raise ValueError("board_reference_unstable")
        # Restrict only to light neutral pixels belonging to the verified board.
        # Border print and reflections are not candidate goods by definition.
        self.surface=self.mask & (self.ref.min(axis=2)>155) & (
            (self.ref.max(axis=2)-self.ref.min(axis=2))<52)
        if self.surface.sum()<.40*self.mask.sum():
            raise ValueError("board_surface")
        self.refsum=self.ref.sum(axis=2)
        self.refchrom=self.ref/np.maximum(self.refsum[:,:,None],1)
        self.previous=-1.
        self.run=[]
        self.emitted=False
        self.windows=[]
        self.fingerprints=set()
        self.blocked=0
        self.blank=0

    def _roi(self,rgb):
        if not isinstance(rgb,np.ndarray) or rgb.shape!=(480,704,3) or rgb.dtype!=np.uint8:
            raise ValueError("unsupported_overhead_raster")
        return rgb[self.top:self.top+self.height,self.left:self.left+self.width]

    def _regions(self,roi):
        cur=roi.astype(np.float32)
        total=cur.sum(axis=2)
        chrom=cur/np.maximum(total[:,:,None],1)
        ratio=total/np.maximum(self.refsum,1)
        delta=np.max(np.abs(chrom-self.refchrom),axis=2)
        warm=self.refchrom[:,:,2]-chrom[:,:,2]>.045
        # Tuned only as triage for the reviewed overhead board raster, not
        # general object detection. Neutral cast shadows often darken without
        # these strong differences; a dark/colored shadow can still pass.
        core=self.surface & ((ratio<.40)|((ratio<1.08)&warm)|((ratio<.72)&(delta>.19)))
        core=ndimage.binary_closing(core,iterations=3)
        core=ndimage.binary_opening(core,iterations=1)
        core &= self.mask
        if core.sum()>.38*self.surface.sum():
            return None # substantial obstruction or lighting change
        labels,_=ndimage.label(core)
        regions=[]
        for i,item in enumerate(ndimage.find_objects(labels),1):
            if item is None:continue
            y,x=item
            area=int(np.count_nonzero(labels[item]==i))
            w,h=x.stop-x.start,y.stop-y.start
            if area<75 or w<5 or h<5:continue
            if area>.29*self.surface.sum():
                return None # do not split/guess a merged or obstructed region
            regions.append(("foreground",self.left+(x.start+x.stop)/2,
                            self.top+(y.start+y.stop)/2,False))
        if len(regions)>8:return None
        return regions

    def feed(self,sec,rgb):
        if (type(sec) not in (int,float) or not math.isfinite(sec)
                or not 0<=sec<=3600 or sec<=self.previous):
            raise ValueError("board_time")
        self.previous=sec
        roi=self._roi(rgb)
        key=hashlib.sha256(roi[self.mask].tobytes()).digest()
        if key in self.fingerprints:
            if not self.emitted:self.run=[] # no independent support
            return
        if len(self.fingerprints)>=14400:raise ValueError("board_frame_limit")
        self.fingerprints.add(key)
        regions=self._regions(roi)
        if not regions:
            self.run=[]
            self.emitted=False
            if regions is None:self.blocked+=1
            else:self.blank+=1
            return
        if (not self.run or sec-self.run[-1][0]>1.1
                or (not self.emitted and sec-self.run[0][0]>20)
                or not _stable(self.run[0][1],regions)):
            self.run=[]
            self.emitted=False
        self.run.append((sec,regions))
        if self.emitted:
            self.run=[self.run[0],self.run[-1]]
            return
        if len(self.run)>=3 and sec-self.run[0][0]>=1:
            # At most 12 qualitatively distinct windows; never count them as
            # purchases. Preserve actual observed timestamps, not interpolated.
            t0,markers=self.run[0]
            mid=self.run[len(self.run)//2][0]
            if len(self.windows)<12:
                self.windows.append(dict(start=t0,at=mid,end=sec,samples=len(self.run),
                     regions=len(markers),review=True))
            self.emitted=True
            self.run=[self.run[0],self.run[-1]]

    def result(self):
        return {"state":"review_only","windows":self.windows.copy(),
                "distinct":len(self.fingerprints),"obstructed":self.blocked,
                "no_region":self.blank,"exit_units":None,"payment":None}

"""Receipt-blind, per-event pointers for review of the wide camera only.

Use *after* frames_of and private profile/scope verification. A person's box
overlapping a display does not establish hand contact or movement of goods.
No item class, sale, identity, image or second camera enters this selector.
"""
import math as _dc_math


_DC_FIXTURES = ("shelf", "cooler", "freezer")


def _dc_score(x):
    return type(x) in (int, float) and 0 <= x <= 1


def _dc_zones(zones):
    if set(zones) != {"aisle", "door", *_DC_FIXTURES}:
        raise ValueError("display_scope")
    for poly in zones.values():
        if not 3 <= len(poly) <= 128 or not all(
                _dc_score(p.get("x")) and _dc_score(p.get("y")) for p in poly):
            raise ValueError("display_polygon")
        area = sum(a["x"]*b["y"] - a["y"]*b["x"] for a,b in zip(poly, poly[1:]+poly[:1]))
        if abs(area) < 1e-8:
            raise ValueError("display_polygon")


def _dc_distance(point, poly, contains):
    """Image-plane distance only, never a physical distance."""
    if contains(point, poly):
        return 0.
    distances = []
    for a,b in zip(poly, poly[1:]+poly[:1]):
        ax,ay,bx,by = a["x"],a["y"],b["x"],b["y"]
        dx,dy = bx-ax,by-ay
        scale = dx*dx+dy*dy
        t = max(0.,min(1.,((point[0]-ax)*dx+(point[1]-ay)*dy)/scale)) if scale else 0.
        distances.append(_dc_math.dist(point,(ax+t*dx,ay+t*dy)))
    return min(distances)


def _dc_proximity(box, zones, contains):
    x,y,u,v = box
    anchor = ((x+u)/2, y+.4*(v-y))
    distances = sorted((_dc_distance(anchor,zones[k],contains),k) for k in _DC_FIXTURES)
    distance, name = distances[0]
    if distance > .065:
        return None, tuple(box), []
    # A large bounding rectangle may overlap multiple fixtures. Use only the
    # torso projection when the nearest fixture is clearly distinct. Never
    # resolve a tie, interpret contact or use any receipt quantity.
    if distances[1][0]-distance < .03:
        return "ambiguous_proximity"
    return name, tuple(box), [distance]


def _dc_sample(d, zones, contains, proximity=False):
    box = d.get("box")
    score = d.get("confidence")
    if (d.get("evidenceQuality") != "usable" or not _dc_score(score) or score < .65
            or d.get("limitations", []) != [] or not isinstance(box, (tuple, list))
            or len(box) != 4 or not all(map(_dc_score, box))
            or box[0] >= box[2] or box[1] >= box[3]):
        return "quality"
    x, y, u, v = box
    foot = ((x+u)/2, v)
    if not contains(foot, zones["aisle"]) or any(
            contains(foot, zones[k]) for k in ("door", *_DC_FIXTURES)):
        return "outside_aisle"
    if proximity:
        return _dc_proximity(box, zones, contains)
    # Match the torso grid of item_instants. Use the foot for exclusion,
    # never for approximating a hand, a shelf or a physical object.
    hits = {}
    for row in (.2, .4, .6):
        for col in (0, .25, .5, .75, 1):
            point = (x+col*(u-x), y+row*(v-y))
            for name in _DC_FIXTURES:
                if contains(point, zones[name]):
                    hits.setdefault(name, []).append(point)
    if len(hits) > 1:
        return "competing_zones"
    name = next(iter(hits), None)
    points = hits.get(name, [])
    if name and len({p[1] for p in points}) < 2:
        return "weak_overlap"
    return name, tuple(box), points


def _dc_cue(before, overlap, after):
    # All three phases have independent support. No padding beyond an
    # observed frame or borrowing samples from an adjacent event.
    if any(len(p) < 2 or p[-1][0]-p[0][0] < .5 for p in (before, overlap, after)):
        return None
    left = [next(s for s in reversed(before) if before[-1][0]-s[0] >= .5), before[-1]]
    right = [after[0], after[-1]]
    if len(overlap) < 3 or right[-1][0]-left[0][0] > 20:
        return None
    # A larger box from a stationary person is insufficient. Check motion
    # toward, then away from the same sampled portion of the fixture.
    peak = max(overlap, key=lambda s: len(s[3]))
    target = tuple(sum(a)/len(a) for a in zip(*peak[3]))

    def distance(sample):
        x, y, u, v = sample[2]
        return _dc_math.dist(((x+u)/2, y+.4*(v-y)), target)

    outside = min(map(distance, left+right))
    if sum(distance(s) <= outside-.04 for s in overlap) < 2:
        return None
    return dict(zone=peak[1], start=left[0][0], first=overlap[0][0], at=peak[0],
                last=overlap[-1][0], end=right[-1][0], support=len(overlap))


def _dc_proximity_cue(before, overlap, after, zones, contains, reject=None):
    def rejected(reason):
        if reject is not None:
            reject(reason)
        return None
    for name,p in (("before",before),("near",overlap),("after",after)):
        if len(p)<2 or p[-1][0]-p[0][0]<.5:
            return rejected("phase_"+name)
    left = [next(s for s in reversed(before) if before[-1][0]-s[0]>=.5),before[-1]]
    right = [after[0],after[-1]]
    if len(overlap)<3:
        return rejected("near_samples")
    if right[-1][0]-left[0][0]>20:
        return rejected("span_gt_20s")
    zone=overlap[0][1]
    def distance(s):
        x,y,u,v=s[2]
        return _dc_distance(((x+u)/2,y+.4*(v-y)),zones[zone],contains)
    outside = min(map(distance,left+right))
    peak=min(overlap,key=distance)
    if sum(distance(s)<=outside-.035 for s in overlap)<2:
        return rejected("distance_delta")
    return dict(zone=zone,start=left[0][0],first=overlap[0][0],at=peak[0],
                last=overlap[-1][0],end=right[-1][0],support=len(overlap),
                basis="projected_proximity_review_only")



class _DcProximityAudit:
    """Observe exactly the accepted tracker stream. No bridging lost samples.

    A local review window means a sustained projected proximity observation,
    not a confirmed approach, touch, pickup, visit count or sale. Boundaries
    are explicit; no static near interval may be converted to an item count.
    """
    def __init__(self):
        self.frames={"far":0,"shelf":0,"cooler":0,"freezer":0}
        self.runs={}
        self.boundaries={}
        self.breaks={}
        self.rejections={}
        self.windows=[]
        self.current=None
        self.left="event_start"

    @staticmethod
    def _inc(d,k):
        d[k]=d.get(k,0)+1

    def reject(self,reason):
        self._inc(self.rejections,reason)

    def _finish(self,right):
        if self.current is None:return
        zone,first,last,n,left=self.current
        self.current=None
        if zone is None:return
        self._inc(self.boundaries,left+"/"+right)
        if n<3 or last-first<1:
            self._inc(self.runs,"short")
        elif last-first>20:
            self._inc(self.runs,"long")
        else:
            self._inc(self.runs,"bounded")
            self.windows.append(dict(zone=zone,start=first,end=last,support=n,
                basis="projected_proximity_window_only",left=left,right=right))

    def reset(self,reason):
        if self.current is not None:
            self._inc(self.breaks,reason)
        self._finish(reason)
        self.left=reason

    def accept(self,t,zone):
        self.frames[zone or "far"]+=1
        if self.current is not None:
            old,first,last,n,left=self.current
            if old==zone:
                self.current=(zone,first,t,n+1,left)
                return
            self._finish("far" if zone is None else "other_zone")
            self.left="far" if old is None else "other_zone"
        self.current=(zone,t,t,1,self.left)

    def result(self):
        self._finish("event_end")
        return dict(frames=self.frames,runs=self.runs,boundaries=self.boundaries,
                    breaks=self.breaks,rejections=self.rejections,windows=self.windows)


def display_review(sequence, zones, contains, tracker_factory, *, proximity=False, diagnostics=False):
    """One already validated GERAL event, up to 1024 samples in UTC seconds.

    Supply the approved zone map, market_access.contains and Tracker factory
    from the same installation. Keep carry_review and door review independent.
    Multiple people break the trajectory even at low detector confidence.
    """
    _dc_zones(zones)
    if diagnostics and not proximity:raise ValueError("diagnostics_scope")
    audit=_DcProximityAudit() if diagnostics else None
    out = dict(samples=0, multi=0, usable=0, excluded={}, cues=[], competing=[],
               state="review_only", exit_units=None)
    pieces, frames, digests = [], set(), set()
    previous = tracked = tracker = last_box = None
    was_multi = False

    def exclude(reason):
        out["excluded"][reason] = out["excluded"].get(reason, 0) + 1

    for t, frame in sequence:
        if (type(t) not in (int, float) or not _dc_math.isfinite(t) or t <= 0
                or (previous is not None and t <= previous)):
            raise ValueError("display_clock")
        key, digest = frame.get("frameId"), frame.get("frameDigest")
        if not key or key in frames or not digest or len(frames) >= 1024:
            raise ValueError("display_anchor")
        frames.add(key)
        out["samples"] += 1
        gap = previous is not None and t-previous > 1.25
        previous = t
        people = [d for d in frame["detections"] if d["class"] == "person"]
        motion = (frame.get("motion") or {}).get("ratio")
        skip = None
        if frame.get("continuityReset"):
            skip = "reset"
        elif digest in digests:
            skip = "repeat"
        elif not _dc_score(motion):
            skip = "missing_motion"
        elif motion >= .6:
            skip = "high_motion"
        digests.add(digest)
        if len(people) > 1:
            out["multi"] += 1
            if was_multi and not gap and not skip:
                out["competing"][-1]["last"] = t
            else:
                out["competing"].append(dict(first=t, last=t))
        was_multi = len(people) > 1 and not skip
        if len(people) != 1:
            skip = "multiple_people" if people else "no_person_detected"
        sample = skip or _dc_sample(people[0], zones, contains, proximity)
        if gap or isinstance(sample, str):
            if audit is not None:audit.reset("time_gap" if gap else sample)
            pieces.clear()
            tracked = tracker = last_box = None
        if isinstance(sample, str):
            exclude(sample)
            continue
        zone, box, points = sample
        if tracker is None:
            tracker = tracker_factory()
        # The shared tracker may annotate its input. Never mutate the ledger
        # frames or forward additional metadata to the tracker.
        d = people[0]
        active, _ = tracker.update([{"class": "person", "box": list(box),
            "confidence": d["confidence"], "evidenceQuality": "usable", "limitations": []}])
        if (len(active) != 1 or active[0].id is None or active[0].observation.get("limitations")
                or tuple(active[0].observation["box"]) != box):
            pieces.clear()
            tracked = tracker = last_box = None
            if audit is not None:audit.reset("tracker")
            exclude("tracker")
            continue
        if (tracked != active[0].id or last_box is None
                or max(abs(a-b) for a,b in zip(box, last_box)) > .18):
            if audit is not None and last_box is not None:audit.reset("track_change_or_jump")
            pieces.clear()
        tracked, last_box = active[0].id, box
        out["usable"] += 1
        if audit is not None:audit.accept(t,zone)
        if not pieces or pieces[-1][0][1] != zone:
            pieces.append([])
            pieces = pieces[-3:]
        pieces[-1].append((t, zone, box, points))
        if (len(pieces) == 3 and pieces[0][0][1] is None
                and pieces[1][0][1] and zone is None and len(pieces[-1]) >= 2
                and pieces[-1][-2][0]-pieces[-1][0][0] < .5 <= t-pieces[-1][0][0]):
            cue = _dc_proximity_cue(*pieces,zones,contains,audit.reject if audit else None) if proximity else _dc_cue(*pieces)
            if cue:
                out["cues"].append(cue)
    if not frames:
        raise ValueError("display_empty")
    if audit is not None:out["diagnostics"]=audit.result()
    return out


def compare_review(sequence, zones, contains, tracker_factory, *, diagnostics=False):
    """Same verified event, two independent selectors, never a product count."""
    seq=list(sequence)
    if not 0<len(seq)<=1024:
        raise ValueError("comparison_size")
    strict=display_review(seq,zones,contains,tracker_factory)
    proximity=display_review(seq,zones,contains,tracker_factory,proximity=True,diagnostics=diagnostics)
    for result in (strict,proximity):
        if (result["samples"]!=len(seq) or result["state"]!="review_only"
                or result["exit_units"] is not None
                or result["usable"]+sum(result["excluded"].values())!=len(seq)
                or any(not seq[0][0]<=c["start"]<c["end"]<=seq[-1][0] for c in result["cues"])):
            raise ValueError("comparison_invariant")
    if strict["multi"]!=proximity["multi"] or strict["competing"]!=proximity["competing"]:
        raise ValueError("comparison_multi")
    if diagnostics:
        audit=proximity["diagnostics"]
        if (sum(audit["frames"].values())!=proximity["usable"]
                or sum(audit["runs"].values())!=sum(audit["boundaries"].values())
                or audit["runs"].get("bounded",0)!=len(audit["windows"])
                or any(not seq[0][0]<=w["start"]<w["end"]<=seq[-1][0]
                       or not 1<=w["end"]-w["start"]<=20 or w["support"]<3
                       for w in audit["windows"])):
            raise ValueError("diagnostics_invariant")
    return {"strict":strict,"proximity":proximity}

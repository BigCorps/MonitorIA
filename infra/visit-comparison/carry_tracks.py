"""Read-only review of short, unambiguous sequences in verified detector frames.

All state is scoped to one event. Never link people or products across cameras,
gaps or events. The signals locate clips, including possible personal belongings.
"""
import math as _ct_math


def _carry_box(d):
    b = d.get("box")
    c = d.get("confidence")
    valid = (d.get("evidenceQuality") == "usable" and
             "ambiguous_track" not in d.get("limitations", []) and
             type(c) in (int, float) and .65 <= c <= 1 and
             isinstance(b, (list, tuple)) and len(b) == 4 and
             all(type(x) in (int, float) and 0 <= x <= 1 for x in b) and
             b[0] < b[2] and b[1] < b[3])
    return b if valid else None


def _carry_step(frame, zones, contains):
    people = [d for d in frame["detections"] if d["class"] == "person"]
    objects = [d for d in frame["detections"] if d["class"] in ("bottle", "cup")]
    if len(people) != 1 or len(objects) != 1 or frame.get("continuityReset"):
        return None
    if (frame.get("motion", {}).get("ratio") or 0) >= .6:
        return None
    person, item = _carry_box(people[0]), _carry_box(objects[0])
    if not person or not item:
        return None
    x, y, u, v = person
    a, b, c, d = item
    point = ((a+c)/2, (b+d)/2)
    if not (x <= point[0] <= u and y <= point[1] <= v):
        return None
    if (c-a)*(d-b) >= .2*(u-x)*(v-y):
        return None
    # A doorway hit uses the foot only for access context, never for a shelf.
    locations = [name for name in ("shelf", "cooler", "freezer", "aisle")
                 if contains(point, zones[name])]
    if len(locations) > 1:
        return None
    if contains(((x+u)/2, v), zones["door"]):
        if locations and locations != ["aisle"]:
            return None
        zone = "door"
    elif locations:
        zone = locations[0]
    else:
        return None
    return objects[0]["class"], point, person, zone


def _carry_summary(run):
    if len(run) < 3 or run[-1][0]-run[0][0] < .5:
        return None
    # Require two consecutive observations per zone. A short excursion into
    # another zone must not bridge two otherwise disconnected stable runs.
    path, points = [], []
    for _, (_, point, _, zone) in run:
        if not path or path[-1][0] != zone:
            path.append([zone, 0])
        path[-1][1] += 1
        points.append(point)
    if any(n < 2 for _, n in path):
        return None
    names = [k for k, _ in path]
    if len(names) < 2 or max(_ct_math.dist(points[0], p) for p in points) < .04:
        return None
    if names[0] == "door":
        signal = "present_at_door"
    elif len(names) == 3 and names[0] == names[-1] and names[1] == "aisle":
        signal = "back_at_display"
    elif names == ["aisle", "door"]:
        signal = "near_door"
    elif len(names) == 2 and names[1] == "aisle":
        signal = "away_from_display"
    elif len(names) == 2 and names[0] == "aisle":
        signal = "toward_display"
    else:
        signal = "mixed_route"
    return dict(kind=run[0][1][0], start=run[0][0], end=run[-1][0], path=names, signal=signal)


def carry_review(sequence, zones, contains):
    """Call after frames_of validates the ledger and profile. No fiscal input."""
    out = dict(samples=0, eligible=0, multi=0, tracks=[])
    run = []
    prev = None

    def flush():
        summary = _carry_summary(run)
        if summary:
            out["tracks"].append(summary)
        run.clear()

    for t, frame in sequence:
        if type(t) not in (int, float) or not _ct_math.isfinite(t) or (prev is not None and t <= prev):
            raise ValueError("invalid_time")
        prev = t
        out["samples"] += 1
        out["multi"] += int(sum(d["class"] == "person" for d in frame["detections"]) > 1)
        step = _carry_step(frame, zones, contains)
        if not step:
            flush()
            continue
        out["eligible"] += 1
        if run:
            last, (kind, point, person, _) = run[-1]
            if (t-last > 1.25 or kind != step[0] or _ct_math.dist(point, step[1]) > .15
                    or max(abs(x-y) for x, y in zip(person, step[2])) > .18):
                flush()
        run.append((t, step))
    flush()
    return out

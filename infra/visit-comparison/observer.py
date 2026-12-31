"""Private review pointers from completed local detector windows. No image column,
new detection, cross-event person identifier, sale association or publication."""
from collections import defaultdict
from datetime import datetime, timezone
import json
import math
import sqlite3
import time


class Hold(Exception):
    pass


def require(condition, code):
    if not condition:
        raise Hold(code)


def instant(value):
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(dt.tzinfo is not None, 'CLOCK')
    return dt.timestamp()


def iso_utc(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat()


class Observations:
    """One short-lived read-only connection. No creation, migration or recovery."""
    def __init__(self, path, org, camera):
        self.org, self.camera = org, camera
        self.db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=.08, isolation_level=None)
        self.db.execute("PRAGMA query_only=ON")
        self.db.execute("PRAGMA trusted_schema=OFF")
        self.db.execute("PRAGMA temp_store=MEMORY")
        self.db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 8 * 1024 * 1024)
        self.db.set_progress_handler(lambda: time.monotonic() > self.deadline, 3000)
        self.deadline = time.monotonic() + .5
        tables = {r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require({'event_windows', 'jobs', 'payloads', 'outcomes'} <= tables, 'LEDGER_FORMAT')

    def close(self):
        self.db.close()

    def events(self, after, before):
        self.deadline = time.monotonic() + .35
        rows = self.db.execute("""SELECT event,last_at FROM event_windows
            WHERE org=? AND camera=? AND terminal=1 AND last_at>=? AND last_at<?
            ORDER BY last_at""", (self.org, self.camera, iso_utc(after), iso_utc(before))).fetchall()
        return [(event, instant(t)) for event, t in rows if after <= instant(t) < before]

    def read(self, event):
        self.deadline = time.monotonic() + .5
        # The primary ledger can be busy. Release the statement before tracking.
        rows = self.db.execute("""SELECT w.position,w.terminal,w.first_at,w.last_at,
            j.status,json_extract(p.context,'$.sessionId'),json_extract(p.context,'$.rules.zones'),
            json_extract(p.context,'$.coverageGaps'),json_extract(o.data,'$.frames'),
            json_extract(o.data,'$.engine.processingType'),json_extract(o.data,'$.coverage.gaps'),
            json_extract(o.data,'$.status'),json_extract(o.data,'$.reason')
            FROM event_windows w JOIN jobs j USING(org,id) JOIN payloads p USING(org,id)
            LEFT JOIN outcomes o USING(org,id)
            WHERE w.org=? AND w.camera=? AND w.event=? AND w.camera=p.camera AND w.event=p.event
            AND json_extract(p.context,'$.source')='api'
            AND json_extract(p.context,'$.analysisType')='deterministic'
            ORDER BY w.position""", (self.org, self.camera, event)).fetchall()
        require(rows and rows[-1][1] == 1, 'NOT_READY')
        return rows


def geometry(profile):
    return {z['id']: [[p['x'], p['y']] for p in z['polygon']]
            for z in profile['zones'] if z['zone_type'] != 'ignore'}


def frames_of(rows, profile, since, now, *, split_sparse=False):
    """Reconcile repeated endpoints exactly as in the shared event replay."""
    expected = geometry(profile)
    last = None
    seen = set()
    for index, row in enumerate(rows):
        pos, final, begin, end, state, session, zones, gaps, raw, engine, missing, outcome, reason = row
        require(pos == index and bool(final) == (index == len(rows)-1)
                and session and session == rows[0][5], 'WINDOW_GAP')
        require(state not in ('queued', 'running', 'enriching', 'generating'), 'NOT_READY')
        # A quiet subwindow may still contain valid frames around an action.
        # No other inconclusive outcome can be used, even for locating clips.
        usable = ((state == 'completed' and reason is None) or
                  (state == 'inconclusive' and reason == 'no_supported_observation'))
        require(usable and outcome == state and engine == 'real_pixels' and raw, 'INCOMPLETE_RESULT')
        require(gaps == '[]' and missing == '[]', 'CAPTURE_GAP')
        actual = json.loads(zones or '[]')
        require(len(actual) == len(expected) and {z['id']: z['polygon'] for z in actual} == expected, 'PROFILE')
        frames = json.loads(raw)
        require(frames and abs(instant(frames[0]['capturedAt']) - instant(begin)) <= .001
                and abs(instant(frames[-1]['capturedAt']) - instant(end)) <= .001, 'WINDOW_CLOCK')
        for i, frame in enumerate(frames):
            t = instant(frame['capturedAt'])
            require(since <= t < now, 'OUTSIDE')
            fid, digest = frame['frameId'], frame['frameDigest']
            require(fid and digest, 'MISSING_ANCHOR')
            size = tuple(frame[k] for k in ('width', 'height', 'effectiveWidth', 'effectiveHeight'))
            if last and not i:
                require(last == (fid, digest, t, size) and not frame.get('continuityReset'), 'WINDOW_GAP')
                continue
            if last:
                require(not frame.get('continuityReset') and last[3] == size and
                        0 < t-last[2] and (split_sparse or t-last[2] <= 2), 'CAPTURE_GAP')
            require(fid not in seen, 'REPLAY')
            seen.add(fid)
            last = (fid, digest, t, size)
            yield t, frame


def at_door(box, polygon, contains):
    # Same narrow review margin as visit-door. Never use it to prove a crossing.
    x, y = (box[0]+box[2])/2, box[3]
    if contains((x, y), polygon):
        return True
    for a,b in zip(polygon, polygon[1:]+polygon[:1]):
        dx,dy = b['x']-a['x'], b['y']-a['y']
        if dx or dy:
            k = max(0, min(1, ((x-a['x'])*dx+(y-a['y'])*dy)/(dx*dx+dy*dy)))
            if math.hypot(x-a['x']-k*dx, y-a['y']-k*dy) <= .02:
                return True
    return False


def observe(rows, profile, since, now, tracker_factory, access, *, locate_only=False):
    """Use existing Tracker and market_access, before selecting a peak frame.
    Results are intervals for private review, not unique visits or exits."""
    scope = access.access_scope(profile, profile)
    require(scope and len(scope[0]) == 1, 'DOOR_PROFILE')
    door = next(iter(scope[0].values()))
    tracker = tracker_factory()
    tracks = defaultdict(list)
    spans = []
    samples = person_frames = near_frames = concurrent = 0
    prev, breaks, split_span = None, 0, False
    for t,frame in frames_of(rows, profile, since, now, split_sparse=locate_only):
        if prev is not None and t-prev > 2:
            tracker = tracker_factory()
            tracks.clear()
            split_span = True
            breaks += 1
        prev = t
        samples += 1
        detected = []
        for d in frame['detections']:
            if d['class'] != 'person':
                continue
            box = d['box']
            require(len(box) == 4 and all(math.isfinite(v) and 0 <= v <= 1 for v in box) and
                    box[0] < box[2] and box[1] < box[3] and 0 <= d['confidence'] <= 1, 'DETECTION')
            detected.append({k:d[k] for k in ('box','class','evidenceQuality','confidence')})
            detected[-1]['limitations'] = list(d.get('limitations', []))
        active,_ = tracker.update(detected)
        people = near = 0
        for track in active:
            d = track.observation
            tracks[track.id].append((frame, d))
            if d['evidenceQuality'] != 'usable' or d['confidence'] < .55:
                continue
            foot = ((d['box'][0]+d['box'][2])/2, d['box'][3])
            if any(access.contains(foot, poly) for poly in scope[2]):
                continue
            people += 1
            near += int(at_door(d['box'], door, access.contains))
        person_frames += int(people > 0)
        if not near:
            continue
        near_frames += 1
        concurrent += int(people > 1)
        lo, hi = max(since, t-2), min(now, t+3)
        if spans and not split_span and spans[-1][1] >= lo:
            spans[-1][1] = hi
        else:
            spans.append([lo,hi])
        split_span = False
    directions = defaultdict(int)
    # Keep review intervals but don't promote a direction from a mixed result.
    for history in (tracks.values() if breaks == 0 and all(r[4] == 'completed' for r in rows) else ()):
        relations,_ = access.evidence_for_track(history, scope, rows[0][2])
        for relation in relations:
            kind = relation['relationType']
            if kind in ('enters','exits'):
                directions[kind] += 1
    info = dict(samples=samples, person_frames=person_frames, near=near_frames, concurrent=concurrent,
                inward=directions['enters'], outward=directions['exits'], spans=spans)
    if locate_only:
        info.update(breaks=breaks, quiet=sum(r[4] == 'inconclusive' for r in rows))
    return info


# Prospective boundary adapter, not civil proof. Call from the existing
# authorized detector consumer, never from a sale/archive mtime or HTTP input.
# A sample is a point: we do not interpolate the interval between samples.
def collect_roundtrip(source, event, profile, since, now, tracker_factory, access,
                      *, scope_digest, profile_revision, exterior, threshold,
                      interiors, authorize):
    import hashlib
    import re

    def hex64(v):
        return isinstance(v, str) and re.fullmatch(r"[0-9a-f]{64}", v) is not None

    def bounded(v):
        return isinstance(v, str) and 0 < len(v) <= 200 and v.isprintable()

    def canonical(v):
        return json.dumps(v, ensure_ascii=True, separators=(",", ":"), allow_nan=False).encode("ascii")

    def hashed(v):
        return hashlib.sha256(canonical(v)).hexdigest()

    def pending(reason):
        # No claim of absence, payment, quantity, uniqueness or civil timing.
        return dict(state="pending", reason=reason)

    try:
        require(isinstance(source, Observations) and bounded(event) and
                hex64(scope_digest) and hex64(profile_revision) and
                profile.get("organizationId") == source.org and
                profile.get("cameraId") == source.camera and
                callable(authorize) and type(interiors) is tuple and interiors and
                all(bounded(x) for x in (exterior, threshold, *interiors)) and
                len(set((exterior, threshold, *interiors))) == len(interiors)+2,
                "BOUNDARY_SCOPE")
        require(type(since) in (int,float) and type(now) in (int,float) and
                math.isfinite(since) and math.isfinite(now) and 0 < now-since <= 12*3600,
                "BOUNDARY_WINDOW")
        # The adapter must compare live grant, exact profile revision, installed
        # producer and event origin under its own authority. The ledger geometry
        # alone is NOT a profile revision. Recheck after reading and processing.
        def live(session):
            require(authorize(scope_digest, source.org, source.camera,
                              profile_revision, event, session) is True,
                    "BOUNDARY_AUTHORIZATION")
        live(None)
        rows = source.read(event)
        require(0 < len(rows) <= 1024 and all(row[4] == "completed" for row in rows),
                "BOUNDARY_INCOMPLETE")
        session = rows[0][5]
        require(bounded(session), "BOUNDARY_SESSION")
        live(session)
        scope = access.access_scope(profile, profile)
        require(scope and set(scope[0]) == {threshold} and
                set(interiors) <= set(scope[1]), "BOUNDARY_PROFILE")
        zones = {z["id"]: z for z in profile["zones"]}
        require(len(zones) == len(profile["zones"]) and
                all(k in zones and zones[k]["zone_type"] != "ignore"
                    for k in (exterior, threshold, *interiors)), "BOUNDARY_PROFILE")
        role = {exterior:"exterior", threshold:"soleira",
                **{k:"interior" for k in interiors}}
        tracker = tracker_factory()
        track_id = None
        seen_digest = set()
        chain = hashlib.sha256(b"rubi-observed-boundaries-v1\0")
        runs = []
        samples = 0
        prev_ms = None
        for t, frame in frames_of(rows, profile, since, now):
            samples += 1
            require(samples <= 12000, "BOUNDARY_BUDGET")
            ms = round(t*1000)
            require(prev_ms is None or 0 < ms-prev_ms <= 2000, "BOUNDARY_GAP")
            prev_ms = ms
            fid, sha = frame["frameId"], frame["frameDigest"]
            require(bounded(fid) and hex64(sha) and sha not in seen_digest and
                    not frame.get("continuityReset"), "BOUNDARY_ANCHOR")
            seen_digest.add(sha)
            people = [d for d in frame["detections"] if d["class"] == "person"]
            # No cross-event linking, guessed identity, interpolated track,
            # concurrent people, low-quality/occluded samples or missing person.
            require(len(people) == 1, "BOUNDARY_AMBIGUOUS")
            p = people[0]
            box = p["box"]
            require(len(box) == 4 and all(type(x) in (int,float) and math.isfinite(x) and
                    0 <= x <= 1 for x in box) and box[0] < box[2] and box[1] < box[3] and
                    p["evidenceQuality"] == "usable" and type(p["confidence"]) in (int,float) and
                    .75 <= p["confidence"] <= 1 and p.get("limitations", []) == [],
                    "BOUNDARY_AMBIGUOUS")
            detected = {k:p[k] for k in ("class","evidenceQuality","confidence")}
            detected["box"] = list(box)
            detected["limitations"] = []
            active, _ = tracker.update([detected])
            require(len(active) == 1 and active[0].observation["box"] == box and
                    active[0].observation.get("limitations", []) == [], "BOUNDARY_TRACK")
            current = active[0].id
            require(current is not None and (track_id is None or current == track_id), "BOUNDARY_TRACK")
            track_id = current
            foot = ((box[0]+box[2])/2, box[3])
            require(not any(access.contains(foot, p) for p in scope[2]), "BOUNDARY_EXCLUDED")
            found = [k for k in role if access.contains(foot, zones[k]["polygon"])]
            require(len(found) == 1, "BOUNDARY_AMBIGUOUS_ZONE")
            z = role[found[0]]
            anchor = [fid, sha, frame["capturedAt"], found[0]]
            chain.update(hashlib.sha256(canonical(anchor)).digest())
            if not runs or runs[-1]["role"] != z:
                runs.append(dict(role=z, first=anchor, last=anchor, count=0, context=[]))
            r = runs[-1]
            r["last"] = anchor
            r["count"] += 1
            # Retain at most first two and last two samples for the existing
            # access-direction engine; never accumulate pixels or all detections.
            r["context"].append((frame, detected))
            if len(r["context"]) > 4:
                del r["context"][2]
        expected = ["exterior","soleira","interior","soleira","exterior"]
        require([r["role"] for r in runs] == expected and
                all(r["count"] >= 2 for r in runs), "BOUNDARY_PARTIAL")
        def direction(x, y, want):
            seq = runs[x]["context"][-2:] + runs[y]["context"][:2]
            relations, _ = access.evidence_for_track(seq, scope, seq[0][0]["capturedAt"])
            supported = [r["relationType"] for r in relations if r["relationType"] in ("enters","exits")]
            require(supported == [want], "BOUNDARY_DIRECTION")
        direction(1,2,"enters")
        direction(2,3,"exits")
        live(session)
        # Stable across retry of exact capture; digest changes if any measured
        # observation changes. No link to fiscal ID, other angle or person ID.
        entry = runs[1]["first"]
        leave = runs[3]["last"]
        ref = hashed(["rubi-boundary-candidate-v1",scope_digest,source.camera,
                      profile_revision,event,session,entry])
        return dict(state="review_only", candidateRef=ref, sourceRevision=chain.hexdigest(),
                    eventRef=hashed([scope_digest,event,session]), profileRevision=profile_revision,
                    entry=entry, exit=leave, observations=samples,
                    zones=[dict(role=r["role"],first=r["first"],last=r["last"],samples=r["count"])
                           for r in runs],
                    pairState="pending_civil_and_second_angle", quantityState="pending_independent_review",
                    fiscalState="pending_independent_link")
    except Hold as e:
        reason = str(e)
        allowed = {"BOUNDARY_SCOPE","BOUNDARY_WINDOW","BOUNDARY_AUTHORIZATION",
                   "BOUNDARY_INCOMPLETE","BOUNDARY_SESSION","BOUNDARY_PROFILE",
                   "BOUNDARY_BUDGET","BOUNDARY_GAP","BOUNDARY_ANCHOR",
                   "BOUNDARY_AMBIGUOUS","BOUNDARY_TRACK","BOUNDARY_EXCLUDED",
                   "BOUNDARY_AMBIGUOUS_ZONE","BOUNDARY_PARTIAL","BOUNDARY_DIRECTION",
                   "NOT_READY","WINDOW_GAP","INCOMPLETE_RESULT","CAPTURE_GAP","PROFILE",
                   "WINDOW_CLOCK","OUTSIDE","MISSING_ANCHOR","REPLAY","CLOCK"}
        return pending(reason if reason in allowed else "BOUNDARY_SOURCE_UNAVAILABLE")
    except Exception:
        # Never propagate data or a dependency error into the recorder/log.
        return pending("BOUNDARY_SOURCE_UNAVAILABLE")

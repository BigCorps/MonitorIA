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

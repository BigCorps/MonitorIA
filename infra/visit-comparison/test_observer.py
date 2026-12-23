"""Synthetic local detector ledger. Neither a station nor a model is required."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

if __package__:
    from . import observer as o
else:
    import observer as o


T = 1_780_000_000


def rectangle(zid, kind, low, high, right=.7):
    corners = [(.3, low), (right, low), (right, high), (.3, high)]
    return dict(id=zid, zone_type=kind, personRoleHint="shared",
                polygon=[dict(x=x, y=y) for x, y in corners])


def profile():
    return dict(cameraId="wide", organizationId="org",
                monitoringGoals=["Prevenção de perdas — trajetória de clientes"],
                zones=[rectangle("door", "entry", .34, .5),
                       rectangle("aisle", "general", .5, .85),
                       rectangle("mask", "ignore", .34, .5, .4)])


def person(y=.45, x=.5, confidence=.92, quality="usable", ambiguous=False):
    return {"class": "person", "box": [x-.08, y-.3, x+.08, y],
            "evidenceQuality": quality, "confidence": confidence,
            "limitations": ["ambiguous_track"] if ambiguous else []}


def frame(index, *people):
    return dict(frameId=f"f{index}", frameDigest=f"{index+1:064x}", capturedAt=o.iso_utc(T+index),
                width=704, height=480, effectiveWidth=704, effectiveHeight=480,
                motion={"ratio": .1}, continuityReset=False, detections=list(people))


def window(frames, pos=0, terminal=1):
    zones = [dict(id=k, polygon=v) for k, v in o.geometry(profile()).items()]
    return [pos, terminal, frames[0]["capturedAt"], frames[-1]["capturedAt"],
            "completed", "session", json.dumps(zones), "[]", json.dumps(frames),
            "real_pixels", "[]", "completed", None]


class Tracker:
    """Stand-in for Tracker.update on ordered, noncrossing fixtures only."""
    def update(self, detections):
        active = []
        for i, d in enumerate(detections):
            d["localTrackId"] = str(i)
            active.append(SimpleNamespace(id=str(i), observation=d))
        return active, False


class Access:
    @staticmethod
    def access_scope(p, task):
        def zones(kind):
            return {z["id"]: z["polygon"] for z in p["zones"] if z["zone_type"] == kind}
        return zones("entry"), zones("general"), list(zones("ignore").values())

    @staticmethod
    def contains(point, polygon):
        x, y = point
        return polygon[0]["x"] <= x < polygon[2]["x"] and polygon[0]["y"] <= y < polygon[2]["y"]

    @staticmethod
    def evidence_for_track(samples, scope, started_at):
        # Exercise the contract with the real module's two directional return values.
        if len(samples) != 4 or any("ambiguous_track" in d["limitations"] for _, d in samples):
            return [], []
        zones = [d["box"][3] < .5 for _, d in samples]
        direction = {(True, True, False, False): "enters", (False, False, True, True): "exits"}
        if tuple(zones) not in direction:
            return [], []
        return [{"relationType": direction[tuple(zones)]}, {"relationType": "occupies"}], []


def observe(*frames):
    return o.observe([window(frames)], profile(), T-1, T+60, Tracker, Access)


class TestReader(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "observations.sqlite"
        row = window([frame(0), frame(1)])
        context = dict(source="api", analysisType="deterministic", sessionId=row[5],
                       rules={"zones": json.loads(row[6])}, coverageGaps=[])
        result = dict(frames=json.loads(row[8]), engine={"processingType": row[9]}, coverage={"gaps": []},
                      status=row[11], reason=row[12])
        # Deliberately omit the evidence table. The reader must never request JPEGs.
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executescript("""
              CREATE TABLE event_windows(org,camera,event,position,terminal,id,first_at,last_at);
              CREATE TABLE jobs(org,id,status);
              CREATE TABLE payloads(org,id,camera,event,context);
              CREATE TABLE outcomes(org,id,data);
            """)
            for org, camera, event, job, terminal in [
                ("org","wide","sample","a",1), ("other","wide","sample","a",1),
                ("org","top","sample","b",1), ("org","wide","open","c",0),
            ]:
                db.execute("INSERT INTO event_windows VALUES (?,?,?,0,?,?,?,?)",
                           (org, camera, event, terminal, job, row[2], row[3]))
                db.execute("INSERT INTO jobs VALUES (?,?,?)", (org, job, row[4]))
                db.execute("INSERT INTO payloads VALUES (?,?,?,?,?)",
                           (org, job, camera, event, json.dumps(context)))
                db.execute("INSERT INTO outcomes VALUES (?,?,?)", (org, job, json.dumps(result)))

    def test_read_only_scoped_terminal_windows(self):
        before = self.path.read_bytes()
        with closing(o.Observations(self.path, "org", "wide")) as source:
            self.assertEqual(source.events(T+1, T+2), [("sample", T+1)])
            self.assertEqual(source.events(T, T+1), [])
            rows = source.read("sample")
            self.assertEqual(len(rows), 1)
            self.assertEqual(len(list(o.frames_of(rows, profile(), T, T+2))), 2)
            with self.assertRaisesRegex(o.Hold, "NOT_READY"):
                source.read("open")
            with self.assertRaises(sqlite3.OperationalError):
                source.db.execute("DELETE FROM jobs")
        self.assertEqual(self.path.read_bytes(), before)

    def test_no_creation_or_cross_camera_payload(self):
        absent = self.path.with_name("missing.sqlite")
        with self.assertRaises(sqlite3.OperationalError):
            o.Observations(absent, "org", "wide")
        self.assertFalse(absent.exists())
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE payloads SET camera='top' WHERE org='org' AND id='a'")
        with closing(o.Observations(self.path, "org", "wide")) as source:
            with self.assertRaisesRegex(o.Hold, "NOT_READY"):
                source.read("sample")


class TestFrames(unittest.TestCase):
    def test_quiet_boundary_reuses_real_frames_without_promoting_an_exit(self):
        seq = [frame(i, person(y)) for i, y in enumerate((.56, .54, .46, .44))]
        a, b = window(seq[:3], terminal=0), window(seq[2:], pos=1)
        b[4] = b[11] = "inconclusive"
        b[12] = "no_supported_observation"
        result = o.observe([a,b],profile(),T,T+10,Tracker,Access)
        self.assertEqual((result["samples"],result["near"],result["outward"]), (4,2,0))
        for k,v in [(4,"completed"), (11,None), (12,"coverage_incomplete"), (12,None),
                    (10,None), (10,'["overload"]'), (9,"simulator")]:
            bad = b.copy()
            bad[k] = v
            with self.subTest(field=k, value=v), self.assertRaises(o.Hold):
                self.frames([a,bad])

    def frames(self, rows, p=None, since=T, now=T+10):
        return list(o.frames_of(rows, p or profile(), since, now))

    def test_boundary_anchor_is_counted_once_only_when_identical(self):
        first = window([frame(0), frame(1)], terminal=0)
        last = window([frame(1), frame(2)], pos=1)
        self.assertEqual([t for t, _ in self.frames([first, last])], [T, T+1, T+2])
        for edit in ({"frameDigest": "f"*64}, {"frameId": "other"}, {"width": 800},
                     {"continuityReset": True}):
            with self.subTest(edit=edit), self.assertRaisesRegex(o.Hold, "WINDOW_GAP"):
                self.frames([first, window([{**frame(1), **edit}, frame(2)], pos=1)])
        with self.assertRaisesRegex(o.Hold, "REPLAY"):
            self.frames([window([frame(0), frame(1), {**frame(2), "frameId": "f0"}])])

    def test_discontinuous_windows(self):
        for index, value, reason in [(0, 1, "WINDOW_GAP"), (1, 0, "WINDOW_GAP"),
                                     (4, "running", "NOT_READY"), (4, "timed_out", "INCOMPLETE_RESULT"),
                                     (7, '["overload"]', "CAPTURE_GAP"), (9, "other", "INCOMPLETE_RESULT"),
                                     (10, '["capture_gap"]', "CAPTURE_GAP")]:
            row = window([frame(0), frame(1)])
            row[index] = value
            with self.subTest(index=index), self.assertRaisesRegex(o.Hold, reason):
                self.frames([row])
        next_window = window([frame(1), frame(2)], pos=1)
        next_window[5] = "different"
        with self.assertRaisesRegex(o.Hold, "WINDOW_GAP"):
            self.frames([window([frame(0), frame(1)], terminal=0), next_window])

    def test_instability_and_gaps(self):
        for bad in (frame(3), {**frame(1), "continuityReset": True}, {**frame(1), "effectiveHeight": 400},
                    {**frame(1), "capturedAt": o.iso_utc(T)}):
            with self.subTest(bad=bad), self.assertRaisesRegex(o.Hold, "CAPTURE_GAP"):
                self.frames([window([frame(0), bad])])

    def test_clock_and_half_open_interval(self):
        with self.assertRaisesRegex(o.Hold, "CLOCK"):
            o.instant("2026-01-01T00:00:00")
        self.assertEqual(o.instant("2026-01-01T00:00:00-03:00"), o.instant("2026-01-01T03:00:00Z"))
        row = window([frame(0), frame(1)])
        with self.assertRaisesRegex(o.Hold, "OUTSIDE"):
            self.frames([row], now=T+1)
        with self.assertRaisesRegex(o.Hold, "OUTSIDE"):
            self.frames([row], since=T+.1)
        row[2] = o.iso_utc(T+.01)
        with self.assertRaisesRegex(o.Hold, "WINDOW_CLOCK"):
            self.frames([row])

    def test_frozen_geometry_and_single_door(self):
        rows = [window([frame(0)])]
        p = profile()
        p["zones"][0]["polygon"][0]["x"] += .05
        with self.assertRaisesRegex(o.Hold, "PROFILE"):
            self.frames(rows, p)
        p["zones"].append(rectangle("second", "entry", .1, .2))
        with self.assertRaisesRegex(o.Hold, "DOOR_PROFILE"):
            o.observe(rows, p, T, T+10, Tracker, Access)


class TestDoor(unittest.TestCase):
    def test_sparse_location_resets_and_never_joins_directions(self):
        seq = [frame(i, person(y)) for i,y in zip((0,1,4,5),(.44,.46,.47,.6))]
        rows=[window(seq)]
        with self.assertRaisesRegex(o.Hold,"CAPTURE_GAP"):
            o.observe(rows,profile(),T,T+8,Tracker,Access)
        res=o.observe(rows,profile(),T,T+8,Tracker,Access,locate_only=True)
        self.assertEqual((res["samples"],res["breaks"],len(res["spans"]),res["inward"]), (4,1,2,0))
        rows[0][7]='["gap"]'
        with self.assertRaisesRegex(o.Hold,"CAPTURE_GAP"):
            o.observe(rows,profile(),T,T+8,Tracker,Access,locate_only=True)

    def test_context_never_includes_the_future(self):
        rows = [window([frame(0, person()), frame(1, person())])]
        result = o.observe(rows, profile(), T, T+1.5, Tracker, Access)
        self.assertEqual(result["spans"], [[T, T+1.5]])

    def test_review_margin_exclusions_and_concurrent_people(self):
        result = observe(frame(0, person(x=.35)), frame(1, person(x=.715)),
                         frame(2, person(), person(y=.65)), frame(3, person(x=.73)),
                         frame(4, person(quality="limited")), frame(5, person(confidence=.54)),
                         frame(6, {"class": "car"}))
        self.assertEqual(result, dict(samples=7, person_frames=3, near=2, concurrent=1,
                                      inward=0, outward=0, spans=[[T-1, T+5]]))

    def test_stable_directions_and_ambiguous_track(self):
        for ys, expected in [([.44,.46,.54,.56], (1, 0)), ([.56,.54,.46,.44], (0, 1))]:
            frames = [frame(i, person(y)) for i, y in enumerate(ys)]
            result = observe(*frames)
            self.assertEqual((result["inward"], result["outward"]), expected)
            frames[1]["detections"][0]["limitations"].append("ambiguous_track")
            result = observe(*frames)
            self.assertEqual((result["inward"], result["outward"]), (0, 0))

    def test_invalid_detection(self):
        for value in (person(x=.99), person(confidence=1.1), person(y=float("nan"))):
            with self.assertRaisesRegex(o.Hold, "DETECTION"):
                observe(frame(0, value))


if __name__ == "__main__":
    unittest.main()

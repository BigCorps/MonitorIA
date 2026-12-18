"""Build a blind inventory, and select work without exposing fiscal/model data."""
import hashlib
import json
import re
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("America/Sao_Paulo")
EXCLUDED = "64a46769-3dc0-4f5c-8f0f-28b2ffbab5c8"
SCOPE = ("organization_id", "site_id", "camera_id")
SALE = ("branch_code", "terminal_id", "sale_id")
FIELDS = SCOPE + ("file_id", "kind", "sha256", "bytes", "starts_at", "ends_at", "event_id",
                  "zone_id", "analysis_zone_id", "part_index", "part_count", "provider") + SALE
FLAGS = {"possible_difference", "difference", "adverse", "inconclusive", "requires_review"}
COMPATIBLE = {"compatible", "no_clear_difference"}


def instant(value):
    dt = datetime.fromisoformat(value)
    if dt.utcoffset() is None:
        raise ValueError("timezone_required")
    return dt.astimezone(timezone.utc)


def blind_manifest(rows, day):
    """Canonical bytes are identical across agents and token generations."""
    start = datetime.combine(date.fromisoformat(day), time.min, tzinfo=ZONE)
    files, sizes = {}, {}
    for row in rows:
        f = {k: row.get(k) for k in FIELDS}
        for k in (*SCOPE, "file_id"):
            f[k] = str(UUID(f[k]))
        if f["organization_id"] == EXCLUDED:
            continue
        a, b = (instant(f[k]) for k in ("starts_at", "ends_at"))
        if b < a:
            raise ValueError("invalid_interval")
        if b < start or a >= start+timedelta(days=1):
            continue
        f.update(starts_at=a.isoformat(), ends_at=b.isoformat())
        digest, size = f["sha256"], f["bytes"]
        if (not re.fullmatch("[a-f0-9]{64}", digest) or type(size) is not int or size <= 0
                or sizes.setdefault(digest, size) != size):
            raise ValueError("invalid_object")
        if f["kind"] == "event":
            UUID(f["event_id"])
            if any(f[k] is not None for k in SALE):
                raise ValueError("invalid_event")
        elif f["kind"] == "sale":
            UUID(f["zone_id"])
            if (not all(f[k] for k in SALE) or f["event_id"] is not None
                    or not 0 <= f["part_index"] < f["part_count"]):
                raise ValueError("invalid_sale")
        else:
            raise ValueError("invalid_kind")
        key = (f["kind"], f["file_id"])
        if files.setdefault(key, f) != f:
            raise ValueError("changed_binding")
    return dict(version=1, day=day, timezone=ZONE.key, files=[files[k] for k in sorted(files)])


def canonical(manifest):
    return json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def fingerprint(manifest):
    return hashlib.sha256(canonical(manifest)).hexdigest()


def operation(f):
    key = [f[k] for k in SCOPE] + [f["kind"]]
    key += [f["event_id"]] if f["kind"] == "event" else [f[k] for k in SALE]
    return fingerprint(key)


def select_work(manifest, mode, decisions=None, history=None, pending=()):
    """Inputs are the final persisted triage flags per operation, never raw receipts.
    Keep the ledger per principal. New evidence must have a stable content digest.
    A pending operation must still pass the current authorization on obtain().
    """
    if mode not in ("pilot", "daily"):
        raise ValueError("unknown_mode")
    groups = defaultdict(list)
    for f in manifest["files"]:
        if f["organization_id"] != EXCLUDED:
            groups[operation(f)].append(f)
    selected, incomplete, missing = [], set(), set(pending)-groups.keys()
    for key, rows in groups.items():
        if mode == "daily":
            signal = (decisions or {}).get(key, {})
            state = signal.get("final")
            old = (history or {}).get(key)
            proof = signal.get("new_indication_sha256")
            new = bool(isinstance(proof, str) and re.fullmatch("[a-f0-9]{64}", proof)
                       and proof not in (old or []))
            if key not in pending:
                if (old is not None or state in COMPATIBLE) and not new:
                    continue
                flagged = (state in FLAGS or signal.get("requires_review") is True
                           or signal.get("adverse") is True)
                if not flagged and not new:
                    if state not in COMPATIBLE and state != "routine":
                        missing.add(key)
                    continue
        if rows[0]["kind"] == "sale":
            rows.sort(key=lambda x: x["part_index"])
            if any(r["part_count"] != len(rows) or r["part_index"] != i
                   or (r["zone_id"], r["analysis_zone_id"]) != (rows[0]["zone_id"], rows[0]["analysis_zone_id"])
                   for i, r in enumerate(rows)):
                incomplete.add(key)
        selected.extend(rows)
    unique = {tuple(f[k] for k in SCOPE)+ (f["sha256"],): f["bytes"] for f in selected}
    return dict(files=selected, pending=sorted(incomplete|missing), distinct=len(unique),
                expected_bytes=sum(unique.values()))


def complement(primary, candidate, why):
    """Explicit operator request only. New scope is checked by the server again."""
    if (not why.strip() or any(primary[k] != candidate[k] for k in SCOPE[:2])
            or candidate["organization_id"] == EXCLUDED or primary["file_id"] == candidate["file_id"]):
        raise ValueError("invalid_complement")
    return dict(file=candidate, related_to=primary["file_id"], reason=why.strip())


def triage_counts(manifest, decisions, findings):
    """Only completed independent adjudications count. One vote per operation."""
    totals = dict(tp=0, fp=0, fn=0, tn=0, pending=0)
    for key in {operation(f) for f in manifest["files"]}:
        decision = decisions.get(key, {})
        state = decision.get("final")
        actual = findings.get(key)
        flagged = (state in FLAGS or decision.get("requires_review") is True or decision.get("adverse") is True)
        if type(actual) is not bool or (not flagged and state not in COMPATIBLE|{"routine"}):
            totals["pending"] += 1
        else:
            totals[("tp" if actual else "fp") if flagged else ("fn" if actual else "tn")] += 1
    return totals


def collect(cameras, day, inventory, expected_sha256=None):
    """Pairs of (private MCP call bound to the owner, authorized camera).
    Recreate independently. Keep all accessible rows even if coverage changed.
    """
    rows = []
    for call, camera in cameras:
        if camera["organization_id"] == EXCLUDED:
            continue
        for kind in ("event", "sale"):
            for item in inventory(call, camera, kind, day):
                rows.append({**item, **{k: camera[k] for k in SCOPE}, "kind": kind})
    manifest = blind_manifest(rows, day)
    return manifest, None if expected_sha256 is None else fingerprint(manifest) == expected_sha256

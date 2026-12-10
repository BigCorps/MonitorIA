"""Durable local outbox. No ERP credentials or raw source rows are stored."""
import hashlib
import re
import json
import sqlite3
from datetime import datetime
from decimal import Decimal, InvalidOperation
from fiscal_details import normalize_details

def timestamp(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("timestamp")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamp requires timezone")
    return parsed.isoformat()

def identifier(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("invalid source identifier")
    return value

def decimal_string(value, places):
    try:
        number = Decimal(str(value))
        if not number.is_finite() or number < 0 or number >= Decimal("100000000000"):
            raise ValueError("invalid amount")
        normalized = number.quantize(Decimal(1).scaleb(-places))
        if normalized != number:
            raise ValueError("excess precision")
        return str(normalized)
    except InvalidOperation as exc:
        raise ValueError("invalid amount") from exc

def flag(value):
    if type(value) is not bool:
        raise ValueError("explicit boolean required")
    return value

def normalize(sale, expected_source=None):
    source = sale.get("source", "syndata")
    if not isinstance(source, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,39}", source):
        raise ValueError("invalid source")
    if expected_source is not None and source != expected_source:
        raise ValueError("source mismatch")
    # Explicit allowlist. Never serialize customer, employee, card or raw ERP data.
    result = {
        "source": source,
        "branchCode": identifier(sale["branchCode"], 30),
        "terminalId": identifier(sale["terminalId"], 60),
        "saleId": identifier(sale["saleId"], 120),
        "openedAt": timestamp(sale.get("openedAt")),
        "receivedAt": timestamp(sale.get("receivedAt")),
        "reversedAt": timestamp(sale.get("reversedAt")),
        "hasPaymentRecord": flag(sale["hasPaymentRecord"]),
        "isReversed": flag(sale["isReversed"]),
        "hasItemCancellation": flag(sale["hasItemCancellation"]),
        "registeredUnits": decimal_string(sale["registeredUnits"], 3),
        "cancelledUnits": decimal_string(sale["cancelledUnits"], 3),
        "totalAmount": None if sale.get("totalAmount") is None else decimal_string(sale["totalAmount"], 2),
    }
    if result["hasPaymentRecord"] and result["receivedAt"] is None:
        raise ValueError("paid sale requires payment time")
    if "fiscalDetails" in sale:
        result["fiscalDetails"]=normalize_details(sale["fiscalDetails"],result)
    return result

class Outbox:
    """One writer per installation. Cursor moves in same transaction as staging.
    Deliver oldest first; acknowledge only the exact revision sent.
    No automatic retention of unacknowledged sales; stop on capacity pressure.
    """
    def __init__(self, path, capacity=100000):
        self.capacity = capacity
        self.db = sqlite3.connect(path)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS checkpoint (id INTEGER PRIMARY KEY CHECK(id=1), cursor TEXT);
        INSERT OR IGNORE INTO checkpoint(id,cursor) VALUES(1,NULL);
        CREATE TABLE IF NOT EXISTS pending (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            sale_key TEXT NOT NULL, revision TEXT NOT NULL, payload TEXT NOT NULL,
            UNIQUE(sale_key,revision));
        """)
    def close(self):
        self.db.close()
    def cursor(self):
        return self.db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    def stage(self, expected_cursor, next_cursor, sales):
        if not isinstance(next_cursor, str) or not next_cursor or len(next_cursor)>1024:
            raise ValueError("invalid cursor")
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            if self.cursor() != expected_cursor:
                raise ValueError("stale checkpoint")
            for sale in sales:
                canonical = normalize(sale)
                payload = json.dumps(canonical, sort_keys=True, separators=(",", ":"))
                key = json.dumps([canonical[x] for x in ("source","branchCode","terminalId","saleId")])
                revision = hashlib.sha256(payload.encode()).hexdigest()
                self.db.execute("INSERT OR IGNORE INTO pending(sale_key,revision,payload) VALUES(?,?,?)",
                                (key, revision, payload))
            if self.db.execute("SELECT COUNT(*) FROM pending").fetchone()[0] > self.capacity:
                raise RuntimeError("outbox capacity exceeded")
            self.db.execute("UPDATE checkpoint SET cursor=? WHERE id=1", (next_cursor,))
    def pending(self, limit=50):
        if not 1 <= limit <= 500:
            raise ValueError("invalid limit")
        rows = self.db.execute("SELECT seq,revision,payload FROM pending ORDER BY seq LIMIT ?", (limit,))
        return [(seq, rev, json.loads(payload)) for seq,rev,payload in rows]
    def acknowledge(self, seq, revision):
        with self.db:
            first = self.db.execute("SELECT seq,revision FROM pending ORDER BY seq LIMIT 1").fetchone()
            if first != (seq, revision):
                return False
            self.db.execute("DELETE FROM pending WHERE seq=? AND revision=?", (seq,revision))
            return True

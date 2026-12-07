"""Shared durable runtime for PDV providers; independent of camera capture.
Experimental local component, not a Windows service or live transport.
"""
import sqlite3
import json
from outbox import normalize, identifier

class ModuleStore:
    """Single writer per installation, provider and store. Canonical receipts
    and review keys only; never raw ERP data. Checkpoint, ledger and pending
    delivery advance atomically. Repeated identical states are suppressed;
    an A->B->A sequence gets three distinct revisions.
    """
    def __init__(self, path, provider, branch, capacity=100000):
        self.provider = identifier(provider, 40)
        self.branch = identifier(branch, 30)
        self.capacity = capacity
        self.db = sqlite3.connect(path)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS module_scope (id INTEGER PRIMARY KEY CHECK(id=1),
            provider TEXT NOT NULL, branch TEXT NOT NULL, cursor TEXT);
        CREATE TABLE IF NOT EXISTS module_ledger (sale_id TEXT PRIMARY KEY,
            revision INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS module_review (sale_id TEXT PRIMARY KEY, reason TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS module_pending (seq INTEGER PRIMARY KEY AUTOINCREMENT,
            sale_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
            UNIQUE(sale_id, revision));
        """)
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO module_scope VALUES(1,?,?,NULL)", (provider, branch))
        if self.db.execute("SELECT provider,branch FROM module_scope").fetchone() != (provider, branch):
            self.db.close()
            raise ValueError("store_scope_mismatch")

    def close(self):
        self.db.close()

    def cursor(self):
        return self.db.execute("SELECT cursor FROM module_scope").fetchone()[0]

    def previous(self, sale_id):
        row = self.db.execute("SELECT payload FROM module_ledger WHERE sale_id=?", (sale_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def apply_page(self, expected_cursor, page, reader, allowed_terminals):
        if not isinstance(page.next_cursor, str) or not page.next_cursor or len(page.next_cursor)>1024:
            raise ValueError("invalid cursor")
        if len(page.records)>100:
            raise ValueError("page limit")
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            if self.cursor()!=expected_cursor:
                raise ValueError("stale checkpoint")
            for record in page.records:
                if record.branch != self.branch:
                    raise ValueError("record outside module scope")
                sale_id = identifier(record.sale_id, 120)
                previous = self.previous(sale_id)
                result = reader.classify(record, previous)
                state = result["state"]
                if state == "ignored" and previous is None:
                    self.db.execute("DELETE FROM module_review WHERE sale_id=?", (sale_id,))
                    continue
                if state != "ready":
                    reason = result.get("reason", "unresolved")
                    # Diagnostic codes only, no exception text/PII.
                    import re
                    if not isinstance(reason,str) or not re.fullmatch(r"[a-z_]{1,80}",reason):
                        reason = "unresolved"
                    self.db.execute("INSERT INTO module_review VALUES(?,?) ON CONFLICT(sale_id) DO UPDATE SET reason=excluded.reason", (sale_id,reason))
                    continue
                sale = normalize(result["sale"], expected_source=self.provider)
                if sale["branchCode"]!=self.branch or sale["saleId"]!=sale_id or sale["terminalId"] not in allowed_terminals:
                    raise ValueError("receipt outside module scope")
                if previous and previous["terminalId"]!=sale["terminalId"]:
                    raise ValueError("terminal reassignment")
                self.db.execute("DELETE FROM module_review WHERE sale_id=?", (sale_id,))
                payload = json.dumps(sale, sort_keys=True, separators=(",", ":"))
                old = self.db.execute("SELECT revision,payload FROM module_ledger WHERE sale_id=?", (sale_id,)).fetchone()
                if old and old[1]==payload:
                    continue
                revision = old[0]+1 if old else 1
                self.db.execute("INSERT INTO module_pending(sale_id,revision,payload) VALUES(?,?,?)", (sale_id,revision,payload))
                self.db.execute("INSERT INTO module_ledger VALUES(?,?,?) ON CONFLICT(sale_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload", (sale_id,revision,payload))
            for table in ("module_pending","module_review","module_ledger"):
                if self.db.execute("SELECT COUNT(*) FROM "+table).fetchone()[0]>self.capacity:
                    raise RuntimeError("module_capacity_exceeded")
            self.db.execute("UPDATE module_scope SET cursor=? WHERE id=1",(page.next_cursor,))

    def pending(self):
        row = self.db.execute("SELECT seq,sale_id,revision,payload FROM module_pending ORDER BY seq LIMIT 1").fetchone()
        return (row[0],row[1],row[2],json.loads(row[3])) if row else None

    def acknowledge(self, seq, sale_id, revision):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            first = self.db.execute("SELECT seq,sale_id,revision FROM module_pending ORDER BY seq LIMIT 1").fetchone()
            if first != (seq,sale_id,revision):
                return False
            self.db.execute("DELETE FROM module_pending WHERE seq=?", (seq,))
            return True

    def reviews(self, limit=100):
        if type(limit) is not int or not 1<=limit<=500:
            raise ValueError("review limit")
        return self.db.execute("SELECT sale_id,reason FROM module_review ORDER BY sale_id LIMIT ?",(limit,)).fetchall()

def sync_once(store, reader, allowed_terminals, *, authorized):
    """The host must refresh scoped authorization before invoking this cycle.
    Delivery, retry scheduler, review rescan and Windows process host are pending.
    """
    if authorized is not True:
        return False
    cursor = store.cursor()
    page = reader.read(cursor)
    store.apply_page(cursor, page, reader, allowed_terminals)
    return True

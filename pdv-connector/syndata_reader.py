"""Syndata Reader for the shared PDV runtime. A transaction factory must
supply an authorized, bounded, read-only Firebird cursor. One page per cycle.
No production scheduler, credentials or driver lifecycle are embedded here.
"""
from datetime import date
import json
from provider import Page, Record
from syndata_queries import page, details, terminal_inventory, scoped_terminal_inventory, order_by_id
from syndata_adapter import map_order
from pilot_policy import eligible_order, activation

class SyndataReader:
    def __init__(self, transaction, store, start, end, allowed_terminals, *, activated_at=None,session_terminal_map=None):
        if type(store) is not int or store<=0:
            raise ValueError("invalid store")
        if type(start) is not date or type(end) is not date or not 0<=(end-start).days<=31:
            raise ValueError("invalid window")
        self.transaction=transaction
        self.store=store
        self.start,self.end=start,end
        self.allowed=set(allowed_terminals)
        self.session_terminal_map=session_terminal_map
        self.activated_at=activation(activated_at) if activated_at is not None else None

    def read(self, cursor):
        # Cursor includes the window and store so it cannot silently be reused
        # for another scan. A scheduler must explicitly begin a new window.
        phase, after_day, after_id="sales",self.start,0
        if cursor is not None:
            data=json.loads(cursor)
            if data["store"]!=self.store or data["start"]!=self.start.isoformat() or data["end"]!=self.end.isoformat():
                raise ValueError("window mismatch")
            phase,after_day,after_id=data["phase"],date.fromisoformat(data["day"]),data["id"]
        if phase not in ("sales","cancellations","done"):
            raise ValueError("invalid phase")
        if phase=="done":
            return Page((),cursor)
        cancel=phase=="cancellations"
        records=[]
        with self.transaction() as cur:
            inventory=scoped_terminal_inventory(terminal_inventory(cur),self.allowed,self.session_terminal_map)
            orders=page(cur,self.store,self.start,self.end,after_day,after_id,cancellations=cancel)
            for order in orders:
                if order["LOJA"]!=self.store:
                    raise ValueError("store mismatch")
                try:
                    items,payments,movements=details(cur,self.store,order["CODIGO"])
                except UnicodeDecodeError:
                    records.append(Record(
                        str(self.store), str(order["CODIGO"]),
                        dict(order=order, encoding_read_error=True)
                    ))
                    continue
                records.append(Record(str(self.store),str(order["CODIGO"]),dict(
                    order=order,items=items,payments=payments,movements=movements,inventory=inventory)))
            if len(orders)==100:
                after_day=orders[-1]["DATA_CANCEL" if cancel else "DATA_VENDA"]
                after_id=orders[-1]["CODIGO"]
            else:
                phase="done" if cancel else "cancellations"
                after_day,after_id=self.start,0
        next_cursor=json.dumps(dict(store=self.store,start=self.start.isoformat(),
            end=self.end.isoformat(),phase=phase,day=after_day.isoformat(),id=after_id),sort_keys=True)
        return Page(tuple(records),next_cursor)

    def _retry_record(self, sale_id):
        order_id = int(sale_id)
        try:
            with self.transaction() as cur:
                order = order_by_id(cur, self.store, order_id)
                if order is None:
                    return None
                if order["LOJA"] != self.store or order["CODIGO"] != order_id:
                    raise ValueError("retry_scope_mismatch")
                inventory = scoped_terminal_inventory(terminal_inventory(cur),self.allowed,self.session_terminal_map)
                items, payments, movements = details(cur, self.store, order_id)
        except UnicodeDecodeError:
            return None

        return Record(
            str(self.store), sale_id,
            dict(order=order, items=items, payments=payments,
                 movements=movements, inventory=inventory)
        )

    def retry_encoding(self, store, allowed, authorized):
        if not authorized():
            return False
        row = store.db.execute(
            "SELECT sale_id FROM module_review "
            "WHERE reason=? ORDER BY rowid LIMIT 1",
            ("encoding_read_error",)
        ).fetchone()
        if row is None:
            return False
        sale_id = row[0]
        record = self._retry_record(sale_id)
        if not authorized():
            return False
        if record is not None:
            cursor = store.cursor()
            if cursor is None:
                return False
            store.apply_page(
                cursor, Page((record,), cursor), self, allowed
            )
        else:
            with store.db:
                store.db.execute(
                    "DELETE FROM module_review WHERE sale_id=? AND reason=?",
                    (sale_id, "encoding_read_error")
                )
                store.db.execute(
                    "INSERT OR IGNORE INTO module_review VALUES(?,?)",
                    (sale_id, "encoding_read_error")
                )
        return True

    def classify(self,record,previous):
        d=record.data
        if self.activated_at is not None:
            decision=eligible_order(d["order"],previous,self.activated_at)
            if decision=="ignore":
                return {"state":"ignored","reason":"before_pilot"}
            if decision=="review":
                return {"state":"review","reason":"sale_time_uncertain"}
        if d.get("encoding_read_error"):
            return {"state":"review","reason":"encoding_read_error"}
        return map_order(d["order"],d["items"],d["payments"],d["movements"],
                         d["inventory"],self.allowed,previous)

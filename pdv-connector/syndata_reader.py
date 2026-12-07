"""Syndata Reader for the shared PDV runtime. A transaction factory must
supply an authorized, bounded, read-only Firebird cursor. One page per cycle.
No production scheduler, credentials or driver lifecycle are embedded here.
"""
from datetime import date
import json
from provider import Page, Record
from syndata_queries import page, details, terminal_inventory
from syndata_adapter import map_order
from pilot_policy import eligible_order, activation

class SyndataReader:
    def __init__(self, transaction, store, start, end, allowed_terminals, *, activated_at=None):
        if type(store) is not int or store<=0:
            raise ValueError("invalid store")
        if type(start) is not date or type(end) is not date or not 0<=(end-start).days<=31:
            raise ValueError("invalid window")
        self.transaction=transaction
        self.store=store
        self.start,self.end=start,end
        self.allowed=set(allowed_terminals)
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
            inventory=terminal_inventory(cur)
            orders=page(cur,self.store,self.start,self.end,after_day,after_id,cancellations=cancel)
            for order in orders:
                if order["LOJA"]!=self.store:
                    raise ValueError("store mismatch")
                items,payments,movements=details(cur,self.store,order["CODIGO"])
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

    def classify(self,record,previous):
        d=record.data
        if self.activated_at is not None:
            decision=eligible_order(d["order"],previous,self.activated_at)
            if decision=="ignore":
                return {"state":"ignored","reason":"before_pilot"}
            if decision=="review":
                return {"state":"review","reason":"sale_time_uncertain"}
        return map_order(d["order"],d["items"],d["payments"],d["movements"],
                         d["inventory"],self.allowed,previous)

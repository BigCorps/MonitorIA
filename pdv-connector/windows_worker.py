"""Experimental Windows process entry point components.
No service registration, no deployment, no automatic discovery of ERP credentials.
The host must run under a dedicated service account with a private ACL directory.
"""
from datetime import datetime,date,timezone,timedelta
from zoneinfo import ZoneInfo
from pathlib import Path
from threading import Event
import json
from windows_vault import Vault
from module_runtime import ModuleStore, sync_once
from transport import ModuleTransport
from supervisor import supervise, drain
from provider import builtins
from firebird_connection import readonly_transaction,target_key
from pilot_policy import activation, scan_window

class Worker:
    def __init__(self, directory, branch, pilot_start, base_url):
        if type(branch) is not int or branch<=0:
            raise ValueError("invalid_local_pilot_policy")
        self.vault=Vault(directory)
        self.control=self.vault.restore_control()
        scope,credential=self.vault.identity()
        self.transport=ModuleTransport(base_url,credential)
        self.branch,self.pilot_start=branch,activation(pilot_start)
        self.directory=Path(directory)
        self.store=None
        self.scope=scope

    def cycle(self):
        now=lambda:datetime.now(timezone.utc)
        envelope=self.transport.control()
        pilot=envelope.pop("pilot",None)
        if not isinstance(pilot,dict) or set(pilot)!={"branchCode","activatedAt"} or pilot["branchCode"]!=str(self.branch):
            raise ValueError("pilot_store_mismatch")
        # The server owns the actual activation instant; local policy only
        # supplies the earliest permitted instant. Never send historical sales.
        server_start=pilot["activatedAt"]
        if server_start is not None:
            start=activation(datetime.fromisoformat(server_start.replace("Z","+00:00")))
            if start<self.pilot_start:
                raise ValueError("pilot_activation_before_local_policy")
        elif not envelope.get("paused"):
            raise ValueError("missing_pilot_activation")
        else:
            start=None
        self.control.accept(envelope,now())
        self.vault.persist_control(self.control)
        cfg=self.control.config
        if not cfg:
            return {"state":"waiting_configuration"}
        if self.control.paused:
            # Renew readiness while waiting for first activation. Repeat only
            # the small metadata preflight; no sales are read while paused.
            if server_start is None:
                from syndata_queries import terminal_inventory,scoped_terminal_inventory
                expected={b["terminalId"] for b in cfg["bindings"]}
                with readonly_transaction(cfg,self.vault,self.scope) as cur:
                    inventory=scoped_terminal_inventory(terminal_inventory(cur),expected,cfg.get("sessionTerminalMap"))
                    if not expected.issubset({t for ts in inventory.values() if len(ts)==1 for t in ts}):
                        raise ValueError("terminal_not_verified")
                    for table,column in (("PEDIDOS","CODIGO"),("PEDITEM","ITEM"),("PEDPAGTO","ORDEM"),("MOVCAIXA","NR_LANCAMENTO")):
                        cur.execute("SELECT "+column+" FROM "+table+" WHERE 1=0")
                self.transport.ready(self.control.revision)
            return {"state":"paused"}
        if start is None or now()<start:
            return {"state":"waiting_pilot_start"}
        self.pilot_start=start
        provider=builtins().resolve(cfg["provider"],cfg["adapterRevision"])
        # Local provisioning pins credential to the exact target. Never follow
        # a changed database with an old password.
        self.vault.database_credentials(self.scope,target_key(cfg))
        def authorized():
            return self.control.can_sync(now(),credentials_present=True,adapter_ready=True)
        if not authorized():
            return {"state":"not_authorized"}
        if self.store is None:
            filename=f"{self.scope.connector_id}-{provider.key}-{self.branch}.db"
            self.store=ModuleStore(self.directory/filename,provider.key,str(self.branch))
        elif self.store.provider!=provider.key:
            raise ValueError("provider_changed_requires_reprovision")
        allowed={b["terminalId"] for b in cfg["bindings"]}
        sent=drain(self.store,self.transport,self.control.revision,authorized,limit=20)
        # Never increase backlog when a slow network leaves pending receipts.
        if self.store.pending() is not None:
            return {"state":"delivering","sent":sent}
        today=now().astimezone(ZoneInfo("America/Sao_Paulo")).date()
        if now()<self.pilot_start:
            return {"state":"waiting_pilot_start"}
        cursor=self.store.cursor()
        if cursor is None:
            start,end=scan_window(self.pilot_start,today)
        else:
            state=json.loads(cursor)
            start,end=date.fromisoformat(state["start"]),date.fromisoformat(state["end"])
            if state["phase"]=="done":
                # Recheck recent orders and cancellations; catch up in bounded
                # windows after offline periods. Older partial changes remain
                # an explicit homologation limitation.
                start,end=scan_window(self.pilot_start,today,end)
                next_cursor=json.dumps(dict(store=self.branch,start=start.isoformat(),end=end.isoformat(),
                    phase="sales",day=start.isoformat(),id=0),sort_keys=True)
                # Persist the new window atomically, including on restart.
                with self.store.db:
                    self.store.db.execute("BEGIN IMMEDIATE")
                    if self.store.cursor()!=cursor:
                        raise ValueError("stale_checkpoint")
                    self.store.db.execute("UPDATE module_scope SET cursor=? WHERE id=1",(next_cursor,))
                cursor=next_cursor
        reader=provider.reader_factory(lambda:readonly_transaction(cfg,self.vault,self.scope),self.branch,start,end,allowed,activated_at=self.pilot_start,session_terminal_map=cfg.get("sessionTerminalMap"))
        read=sync_once(self.store,reader,allowed,authorized=authorized())
        retry = False
        retry_error = None

        if read and authorized() and self.store.pending() is None:
            try:
                retry = reader.retry_encoding(self.store, allowed, authorized)
            except Exception as exc:
                retry_error = type(exc).__name__

        return {"state":"cycle_complete","sent":sent,"read":read,
                "encodingRetry":retry,"retryError":retry_error}

    def run(self,stop:Event,report):
        try:
            supervise(self.cycle,stop,report=report,poll=30)
        finally:
            if self.store is not None:
                self.store.close()

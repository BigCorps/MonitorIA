"""Privileged local provisioning. Runs inside the dedicated service account."""
from datetime import datetime,timezone
import json
from control import Scope, Control, exact
from local_handoff import accept_identity,MAX_HANDOFF
from local_policy import save_policy
from transport import ModuleTransport
from firebird_connection import target_key,readonly_transaction
from windows_vault import Vault

def handler(directory):
    vault=Vault(directory)
    def handle(raw):
        request=json.loads(raw.decode("utf-8"))
        if set(request)=={"scope","credential"}:
            return accept_identity(vault,raw)
        exact(request,("action","baseUrl","user","password"))
        if request["action"]!="configure_database":
            raise ValueError("invalid_local_action")
        scope,credential=vault.identity()
        base=request["baseUrl"]
        transport=ModuleTransport(base,credential)
        envelope=transport.control()
        pilot=envelope.pop("pilot",None)
        control=Control(scope)
        now=datetime.now(timezone.utc)
        control.accept(envelope,now)
        if not control.paused or not control.config or not isinstance(pilot,dict) or set(pilot)!={"branchCode","activatedAt"} or pilot["activatedAt"] is not None:
            raise ValueError("configure_only_before_activation")
        branch=int(pilot["branchCode"])
        user,password=request["user"],request["password"]
        target=target_key(control.config)
        # Check the exact read-only connection and access to required tables
        # before saving credentials. No sales or personal data are returned.
        class Candidate:
            def database_credentials(self,s,t):
                if (s,t)!=(scope,target):raise ValueError("candidate_scope")
                return user,password
        from syndata_queries import terminal_inventory,scoped_terminal_inventory
        with readonly_transaction(control.config,Candidate(),scope) as cur:
            expected={b["terminalId"] for b in control.config["bindings"]}
            inventory=scoped_terminal_inventory(terminal_inventory(cur),expected,control.config.get("sessionTerminalMap"))
            if not expected.issubset({t for ts in inventory.values() if len(ts)==1 for t in ts}):
                raise ValueError("terminal_not_verified")
            for table,column in (("PEDIDOS","CODIGO"),("PEDITEM","ITEM"),("PEDPAGTO","ORDEM"),("MOVCAIXA","NR_LANCAMENTO")):
                cur.execute("SELECT "+column+" FROM "+table+" WHERE 1=0")
        vault.save_database_credentials(scope,user,password,target)
        if not (vault.directory/"pilot.bin").exists():
            save_policy(vault,scope,branch,now,base)
        vault.persist_control(control)
        transport.ready(control.revision)
        return b"OK"
    return handle

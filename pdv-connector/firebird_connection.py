"""Provider connection factory. Read-only snapshot, local credentials only.
Firebird 3 driver API and query plans still require real-client homologation.
"""
from contextlib import contextmanager
from control import parse_config
import json
import os
from pathlib import Path
import sys

def target_key(config):
    c=parse_config(config)
    return json.dumps([c["provider"],c["host"],c["port"],c["database"],c["driver"],c["charset"]],separators=(",",":"))

@contextmanager
def readonly_transaction(config, vault, scope):
    c=parse_config(config)
    user,password=vault.database_credentials(scope,target_key(c))
    if user.strip().upper() in ("SYSDBA","RDB$ADMIN"):
        raise ValueError("restricted_account_required")
    dsn=f'{c["host"]}/{c["port"]}:{c["database"]}'
    # Windows uses only the privately packaged client, never the ERP's DLL.
    client=None
    if os.name=="nt":
        client=Path(sys.executable).resolve().parent/"firebird-client"/"fbclient.dll"
        if not client.is_file() or client.is_symlink():
            raise RuntimeError("private_firebird_client_missing")
    if c["driver"]=="modern":
        from firebird.driver import connect,tpb,Isolation,TraAccessMode,driver_config
        if client is not None:
            driver_config.fb_client_library.value=str(client)
        con=connect(dsn,user=user,password=password,charset=c["charset"])
        try:
            tx=con.transaction_manager(tpb(Isolation.SNAPSHOT,lock_timeout=3,access_mode=TraAccessMode.READ))
            tx.begin()
            try:
                cur=tx.cursor()
                try: yield cur
                finally: cur.close()
            finally: tx.rollback()
        finally: con.close()
    else:
        # FDB: explicit read-only, concurrency (snapshot), no-wait transaction.
        import fdb
        con=fdb.connect(dsn=dsn,user=user,password=password,charset=c["charset"],fb_library_name=str(client) if client else None)
        try:
            con.begin(bytes((3,8,2,7)))
            try:
                cur=con.cursor()
                try: yield cur
                finally: cur.close()
            finally: con.rollback()
        finally: con.close()

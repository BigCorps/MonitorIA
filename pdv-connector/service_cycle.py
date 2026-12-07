"""One bounded service cycle; suitable for a separate Windows process host.
The host must supply protected state persistence, local credential vault, an
authorized reader and a fresh time source. No OS service registration here.
"""
from datetime import datetime, timezone
from module_runtime import sync_once
from transport import deliver_one
from provider import builtins

def tick(control, store, transport, reader, *, credentials_present, persist_control, clock=None):
    clock=clock or (lambda:datetime.now(timezone.utc))
    envelope=transport.control()
    control.accept(envelope,clock())
    # No effect if durable control cannot be written.
    persist_control(control)
    cfg=control.config
    if not cfg or control.paused:
        return {"state":"paused","sent":False,"read":False}
    provider=builtins().resolve(cfg["provider"],cfg["adapterRevision"])
    if store.provider!=provider.key or not isinstance(reader,provider.reader_factory):
        raise ValueError("provider_mismatch")
    if str(reader.store)!=store.branch:
        raise ValueError("store_mismatch")
    allowed={b["terminalId"] for b in cfg["bindings"]}
    if set(reader.allowed)!=allowed:
        raise ValueError("terminal_scope_mismatch")
    def authorized():
        return control.can_sync(clock(),credentials_present=credentials_present,adapter_ready=True)
    if not authorized():
        return {"state":"not_authorized","sent":False,"read":False}
    # Deliver pending first. Do not add more work during delivery failures.
    sent=deliver_one(store,transport,control.revision,authorized=authorized())
    read=sync_once(store,reader,allowed,authorized=authorized())
    return {"state":"cycle_complete","sent":sent,"read":read}

# Windows host requirements:
# - separate service account/ACL and DPAPI-protected scoped credentials;
# - job object limits, one worker, stop event, exponential bounded retry;
# - construct reader from validated, scoped configuration and store;
# - persist windows/recheck plans, reconcile unresolved rows, recover revisions;
# - cancel on expired lease or stop, never kill camera or Firebird services.
# This cycle intentionally stops on errors; it is not a full supervisor.

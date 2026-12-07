"""Experimental Windows SCM entry point using the native service dispatcher.
A signed installer must register this executable under a dedicated service
identity, provision its private directory, and configure delayed automatic start.
No service installation, privilege escalation, or camera service changes here.
"""
import ctypes as C
from ctypes import wintypes as W
from pathlib import Path
from threading import Event, Thread, Lock
import sys
import os

SERVICE_NAME="MonitorIAPdvPilot"
class Status(C.Structure):
    _fields_=[(key,W.DWORD) for key in ("service_type","state","accepted",
        "exit_code","specific_exit_code","checkpoint","wait_hint")]

def dispatch(directory):
    if os.name!="nt":
        raise OSError("windows_required")
    private=Path(directory).resolve(strict=True)
    from windows_host import run
    adv=C.WinDLL("advapi32",use_last_error=True)
    STOP=Event()
    main_cb=C.WINFUNCTYPE(None,W.DWORD,C.POINTER(W.LPWSTR))
    handler_cb=C.WINFUNCTYPE(W.DWORD,W.DWORD,W.DWORD,C.c_void_p,C.c_void_p)
    class Entry(C.Structure):
        _fields_=[("name",W.LPWSTR),("main",main_cb)]
    adv.RegisterServiceCtrlHandlerExW.argtypes=[W.LPCWSTR,handler_cb,C.c_void_p]
    adv.RegisterServiceCtrlHandlerExW.restype=W.HANDLE
    adv.SetServiceStatus.argtypes=[W.HANDLE,C.POINTER(Status)]
    adv.SetServiceStatus.restype=W.BOOL
    adv.StartServiceCtrlDispatcherW.argtypes=[C.POINTER(Entry)]
    adv.StartServiceCtrlDispatcherW.restype=W.BOOL
    handle=None
    def status(state,accepted=0,exit_code=0,checkpoint=0,wait=0):
        if handle:
            adv.SetServiceStatus(handle,C.byref(Status(0x10,state,accepted,exit_code,0,checkpoint,wait)))
    @handler_cb
    def handler(code,event_type,event_data,context):
        if code in (1,5):
            STOP.set()
            status(3,checkpoint=1,wait=10000)
        return 0
    @main_cb
    def service_main(argc,argv):
        nonlocal handle
        handle=adv.RegisterServiceCtrlHandlerExW(SERVICE_NAME,handler,None)
        if not handle:
            return
        status(2,checkpoint=1,wait=10000)
        try:
            from windows_pipe import serve,resolve_service_sid
            from windows_job import run_bounded
            helper=Path(__file__).with_name("windows_provision_child.py").resolve(strict=True)
            cycle_lock=Lock()
            def handle_handoff(payload):
                if not cycle_lock.acquire(timeout=2):return b"NO"
                try:
                    result=run_bounded([sys.executable,"-E","-s",str(helper),str(private)],timeout=60,stop=STOP,payload=payload)
                    return b"OK" if result==0 else b"NO"
                finally:cycle_lock.release()
            def provision():
                try: serve(STOP,handle_handoff,resolve_service_sid())
                except Exception: STOP.set()
            pipe=Thread(target=provision,daemon=True)
            pipe.start()
            status(4,accepted=0x1|0x4)
            run(private,STOP,lambda _:None,cycle_lock)
            STOP.set()
            pipe.join(timeout=6)
            status(1,exit_code=1064 if pipe.is_alive() else 0)
        except Exception:
            status(1,exit_code=1064)
    table=(Entry*2)(Entry(SERVICE_NAME,service_main),Entry(None,main_cb()))
    if not adv.StartServiceCtrlDispatcherW(table):
        raise OSError("service_dispatch_failed")

if __name__=="__main__":
    if len(sys.argv)!=2:
        sys.exit(2)
    try:
        dispatch(sys.argv[1])
    except Exception:
        sys.exit(1)

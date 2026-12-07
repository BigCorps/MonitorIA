"""Local Windows named pipe for handoff, no remote clients.

Server restricts access to SYSTEM, elevated Administrators and its own service
SID. Client checks the running SCM wrapper and pipe process executable paths
and the exact dedicated service account before sending secrets. Nonblocking server polling bounds abandoned clients. Requires native
Windows security, service identity and integration tests before use.
"""
import ctypes as C
from ctypes import wintypes as W
import os
import sys
from pathlib import Path
from time import monotonic,sleep
from local_handoff import MAX_HANDOFF

NAME=r"\\.\pipe\MonitorIA.PdvPilot.v1"
SERVICE="MonitorIAPdvPilot"
INVALID=C.c_void_p(-1).value
class SecurityAttributes(C.Structure):
    _fields_=[("length",W.DWORD),("descriptor",C.c_void_p),("inherit",W.BOOL)]
class ServiceStatus(C.Structure):
    _fields_=[(key,W.DWORD) for key in ("type","state","accepted","exit_code","specific","checkpoint","wait_hint","pid","flags")]

def apis():
    if os.name!="nt": raise OSError("windows_required")
    k=C.WinDLL("kernel32",use_last_error=True)
    a=C.WinDLL("advapi32",use_last_error=True)
    defs=[
      (k,"CreateNamedPipeW",[W.LPCWSTR,W.DWORD,W.DWORD,W.DWORD,W.DWORD,W.DWORD,W.DWORD,C.POINTER(SecurityAttributes)],W.HANDLE),
      (k,"ConnectNamedPipe",[W.HANDLE,C.c_void_p],W.BOOL),
      (k,"DisconnectNamedPipe",[W.HANDLE],W.BOOL),
      (k,"CreateFileW",[W.LPCWSTR,W.DWORD,W.DWORD,C.c_void_p,W.DWORD,W.DWORD,W.HANDLE],W.HANDLE),
      (k,"ReadFile",[W.HANDLE,C.c_void_p,W.DWORD,C.POINTER(W.DWORD),C.c_void_p],W.BOOL),
      (k,"WriteFile",[W.HANDLE,C.c_void_p,W.DWORD,C.POINTER(W.DWORD),C.c_void_p],W.BOOL),
      (k,"GetNamedPipeServerProcessId",[W.HANDLE,C.POINTER(W.ULONG)],W.BOOL),
      (k,"SetNamedPipeHandleState",[W.HANDLE,C.POINTER(W.DWORD),C.c_void_p,C.c_void_p],W.BOOL),
      (k,"CloseHandle",[W.HANDLE],W.BOOL),
      (k,"LocalFree",[C.c_void_p],C.c_void_p),
      (a,"ConvertStringSecurityDescriptorToSecurityDescriptorW",[W.LPCWSTR,W.DWORD,C.POINTER(C.c_void_p),C.c_void_p],W.BOOL),
      (a,"OpenSCManagerW",[W.LPCWSTR,W.LPCWSTR,W.DWORD],W.HANDLE),
      (a,"OpenServiceW",[W.HANDLE,W.LPCWSTR,W.DWORD],W.HANDLE),
      (a,"QueryServiceStatusEx",[W.HANDLE,C.c_int,C.c_void_p,W.DWORD,C.POINTER(W.DWORD)],W.BOOL),
      (a,"CloseServiceHandle",[W.HANDLE],W.BOOL)]
    for dll,name,args,result in defs:
        f=getattr(dll,name);f.argtypes=args;f.restype=result
    return k,a

def service_pid(a):
    scm=a.OpenSCManagerW(None,None,1)
    if not scm: raise OSError("scm_access_failed")
    svc=None
    try:
        svc=a.OpenServiceW(scm,SERVICE,4)
        if not svc: raise OSError("service_not_registered")
        state=ServiceStatus();needed=W.DWORD()
        if not a.QueryServiceStatusEx(svc,0,C.byref(state),C.sizeof(state),C.byref(needed)) or state.state!=4 or not state.pid:
            raise OSError("service_not_running")
        return state.pid
    finally:
        if svc:a.CloseServiceHandle(svc)
        a.CloseServiceHandle(scm)

def verify_service_process(k,a,pid,expected_image,expected_sid):
    """Fail closed: only the signed-install path running as this virtual account."""
    k.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD]
    k.OpenProcess.restype=W.HANDLE
    k.QueryFullProcessImageNameW.argtypes=[W.HANDLE,W.DWORD,W.LPWSTR,C.POINTER(W.DWORD)]
    k.QueryFullProcessImageNameW.restype=W.BOOL
    a.OpenProcessToken.argtypes=[W.HANDLE,W.DWORD,C.POINTER(W.HANDLE)]
    a.OpenProcessToken.restype=W.BOOL
    a.GetTokenInformation.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD,C.POINTER(W.DWORD)]
    a.GetTokenInformation.restype=W.BOOL
    a.ConvertSidToStringSidW.argtypes=[C.c_void_p,C.POINTER(W.LPWSTR)]
    a.ConvertSidToStringSidW.restype=W.BOOL
    process=k.OpenProcess(0x1000,False,pid) # PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        raise OSError("service_process_unavailable")
    token=W.HANDLE()
    try:
        name=C.create_unicode_buffer(32768)
        length=W.DWORD(len(name))
        if not k.QueryFullProcessImageNameW(process,0,name,C.byref(length)):
            raise OSError("service_image_unavailable")
        if os.path.normcase(os.path.realpath(name.value)) != os.path.normcase(os.path.realpath(expected_image)):
            raise OSError("service_image_mismatch")
        if not a.OpenProcessToken(process,8,C.byref(token)): # TOKEN_QUERY
            raise OSError("service_token_unavailable")
        needed=W.DWORD()
        a.GetTokenInformation(token,1,None,0,C.byref(needed)) # TokenUser
        if not 0<needed.value<=65536:
            raise OSError("service_token_size")
        buf=C.create_string_buffer(needed.value)
        if not a.GetTokenInformation(token,1,buf,len(buf),C.byref(needed)):
            raise OSError("service_token_query_failed")
        # TOKEN_USER starts with SID_AND_ATTRIBUTES, whose first field is PSID.
        sid=C.cast(buf,C.POINTER(C.c_void_p))[0]
        value=W.LPWSTR()
        if not sid or not a.ConvertSidToStringSidW(sid,C.byref(value)):
            raise OSError("service_token_sid_failed")
        try:
            if value.value!=expected_sid:
                raise OSError("service_account_mismatch")
        finally:
            k.LocalFree(C.cast(value,C.c_void_p))
    finally:
        if token.value:
            k.CloseHandle(token)
        k.CloseHandle(process)

def verify_pipe_server(k,a,h):
    pid=W.ULONG()
    if not k.GetNamedPipeServerProcessId(h,C.byref(pid)) or not pid.value:
        raise OSError("pipe_server_identity_missing")
    wrapper_pid=service_pid(a)
    runtime=Path(sys.executable).resolve()
    wrapper=runtime.parent.parent/"monitoria-pdv-service.exe"
    sid=resolve_service_sid()
    # WinSW is the SCM process; the pipe is served by its isolated Python host.
    # Both must be running from the same protected install under the service SID.
    verify_service_process(k,a,wrapper_pid,str(wrapper),sid)
    verify_service_process(k,a,pid.value,str(runtime),sid)
    confirmed=W.ULONG()
    if (not k.GetNamedPipeServerProcessId(h,C.byref(confirmed)) or
        confirmed.value!=pid.value or service_pid(a)!=wrapper_pid):
        raise OSError("pipe_server_changed")

def read_message(k,h,deadline):
    b=C.create_string_buffer(MAX_HANDOFF+1)
    n=W.DWORD()
    while monotonic()<deadline:
        if k.ReadFile(h,b,len(b),C.byref(n),None):
            if 0<n.value<=MAX_HANDOFF:return b.raw[:n.value]
            raise ValueError("invalid_pipe_message")
        if C.get_last_error() not in (232,536):raise OSError("pipe_read_failed")
        sleep(.05)
    raise TimeoutError("pipe_timeout")

def write_message(k,h,data):
    n=W.DWORD()
    b=C.create_string_buffer(data)
    if not k.WriteFile(h,b,len(data),C.byref(n),None) or n.value!=len(data):
        raise OSError("pipe_write_failed")

def send(data, *, response_timeout=70):
    if not isinstance(data,bytes) or not 0<len(data)<=MAX_HANDOFF:raise ValueError("invalid_handoff")
    k,a=apis()
    deadline=monotonic()+5
    while True:
        # SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION: server cannot
        # impersonate the privileged client beyond identity inspection.
        h=k.CreateFileW(NAME,0xc0000000,0,None,3,0x00110000,None)
        if h!=INVALID:break
        if monotonic()>=deadline:raise OSError("pipe_unavailable")
        sleep(.1)
    try:
        verify_pipe_server(k,a,h)
        mode=W.DWORD(2|1)
        if not k.SetNamedPipeHandleState(h,C.byref(mode),None,None):raise OSError("pipe_mode_failed")
        write_message(k,h,data)
        if read_message(k,h,monotonic()+response_timeout)!=b"OK":raise OSError("handoff_rejected")
    finally:k.CloseHandle(h)

def serve(stop,handler,service_sid):
    if not service_sid.startswith("S-1-5-80-") or not all(x.isdigit() for x in service_sid.split("-")[2:]):
        raise ValueError("invalid_service_sid")
    k,a=apis();desc=C.c_void_p()
    # Administrators are explicitly trusted local operators; ordinary users
    # and network clients cannot access the pipe.
    sddl="D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;"+service_sid+")"
    if not a.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl,1,C.byref(desc),None):
        raise OSError("pipe_acl_failed")
    sa=SecurityAttributes(C.sizeof(SecurityAttributes),desc,False)
    try:
        # DUPLEX | FIRST_PIPE_INSTANCE; MESSAGE | READMODE_MESSAGE | NOWAIT | REJECT_REMOTE_CLIENTS.
        h=k.CreateNamedPipeW(NAME,3|0x80000,4|2|1|8,1,8192,8192,1000,C.byref(sa))
    finally:k.LocalFree(desc)
    if h==INVALID:raise OSError("pipe_create_failed")
    try:
        while not stop.is_set():
            ok=k.ConnectNamedPipe(h,None)
            err=0 if ok else C.get_last_error()
            if not ok and err not in (535,):
                if err in (536,232): 
                    if err==232:k.DisconnectNamedPipe(h)
                    stop.wait(.1);continue
                raise OSError("pipe_connect_failed")
            try:
                data=read_message(k,h,monotonic()+5)
                reply=handler(data)
                write_message(k,h,b"OK" if reply==b"OK" else b"NO")
                # Client sends an empty follow-up by closing; allow it to read
                # before disconnecting. No FlushFileBuffers indefinite wait.
                stop.wait(.25)
            except Exception:
                try:write_message(k,h,b"NO")
                except Exception:pass
            finally:k.DisconnectNamedPipe(h)
    finally:k.CloseHandle(h)

def resolve_service_sid():
    k,a=apis()
    lookup=a.LookupAccountNameW
    lookup.argtypes=[W.LPCWSTR,W.LPCWSTR,C.c_void_p,C.POINTER(W.DWORD),W.LPWSTR,C.POINTER(W.DWORD),C.POINTER(W.DWORD)]
    lookup.restype=W.BOOL
    convert=a.ConvertSidToStringSidW
    convert.argtypes=[C.c_void_p,C.POINTER(W.LPWSTR)]
    convert.restype=W.BOOL
    sid_len=W.DWORD();domain_len=W.DWORD();kind=W.DWORD()
    name="NT SERVICE\\"+SERVICE
    lookup(None,name,None,C.byref(sid_len),None,C.byref(domain_len),C.byref(kind))
    if not sid_len.value or sid_len.value>1024 or domain_len.value>1024:
        raise OSError("service_sid_lookup_failed")
    sid=C.create_string_buffer(sid_len.value)
    domain=C.create_unicode_buffer(max(1,domain_len.value))
    if not lookup(None,name,sid,C.byref(sid_len),domain,C.byref(domain_len),C.byref(kind)):
        raise OSError("service_sid_lookup_failed")
    text=W.LPWSTR()
    if not convert(sid,C.byref(text)):raise OSError("service_sid_convert_failed")
    try:return text.value
    finally:k.LocalFree(C.cast(text,C.c_void_p))

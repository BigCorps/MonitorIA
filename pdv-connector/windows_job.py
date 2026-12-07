"""Windows Job Object limit for the dedicated PDV child only.

The child entrypoint must wait for a one-byte startup permit on stdin before
opening any database or network connection. Installer must establish a signed
trusted executable and private directory. No remote command or secret arguments.
Not a registered Windows service; this implementation requires Windows tests.
"""
import ctypes as C
from ctypes import wintypes as W
import os
import subprocess
from time import monotonic

class BasicLimits(C.Structure):
    _fields_=[("PerProcessUserTimeLimit",C.c_longlong),
              ("PerJobUserTimeLimit",C.c_longlong),
              ("LimitFlags",W.DWORD),("MinimumWorkingSetSize",C.c_size_t),
              ("MaximumWorkingSetSize",C.c_size_t),("ActiveProcessLimit",W.DWORD),
              ("Affinity",C.c_size_t),("PriorityClass",W.DWORD),
              ("SchedulingClass",W.DWORD)]

class IoCounters(C.Structure):
    _fields_=[(x,C.c_ulonglong) for x in ("ReadOperationCount","WriteOperationCount",
              "OtherOperationCount","ReadTransferCount","WriteTransferCount","OtherTransferCount")]

class ExtendedLimits(C.Structure):
    _fields_=[("BasicLimitInformation",BasicLimits),("IoInfo",IoCounters),
              ("ProcessMemoryLimit",C.c_size_t),("JobMemoryLimit",C.c_size_t),
              ("PeakProcessMemoryUsed",C.c_size_t),("PeakJobMemoryUsed",C.c_size_t)]

class CpuLimits(C.Structure):
    _fields_=[("ControlFlags",W.DWORD),("CpuRate",W.DWORD)]

class Job:
    def __init__(self, *, memory_mb=256,cpu_percent=10):
        if os.name!="nt":
            raise OSError("windows_required")
        if type(memory_mb) is not int or not 128<=memory_mb<=512 or type(cpu_percent) is not int or not 1<=cpu_percent<=20:
            raise ValueError("invalid_limits")
        k=C.WinDLL("kernel32",use_last_error=True)
        k.CreateJobObjectW.argtypes=[C.c_void_p,W.LPCWSTR]
        k.CreateJobObjectW.restype=W.HANDLE
        k.SetInformationJobObject.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD]
        k.SetInformationJobObject.restype=W.BOOL
        k.AssignProcessToJobObject.argtypes=[W.HANDLE,W.HANDLE]
        k.AssignProcessToJobObject.restype=W.BOOL
        k.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD]
        k.OpenProcess.restype=W.HANDLE
        k.CloseHandle.argtypes=[W.HANDLE]
        k.CloseHandle.restype=W.BOOL
        self.k=k
        self.handle=k.CreateJobObjectW(None,None)
        if not self.handle:
            raise OSError("job_create_failed")
        try:
            info=ExtendedLimits()
            # KILL_ON_JOB_CLOSE | PROCESS_MEMORY | ACTIVE_PROCESS
            info.BasicLimitInformation.LimitFlags=0x2000|0x100|0x8
            info.BasicLimitInformation.ActiveProcessLimit=1
            info.ProcessMemoryLimit=memory_mb*1024*1024
            if not k.SetInformationJobObject(self.handle,9,C.byref(info),C.sizeof(info)):
                raise OSError("job_memory_limit_failed")
            cpu=CpuLimits(0x1|0x4,cpu_percent*100)
            if not k.SetInformationJobObject(self.handle,15,C.byref(cpu),C.sizeof(cpu)):
                raise OSError("job_cpu_limit_failed")
        except Exception:
            self.close()
            raise
    def assign(self,pid):
        # PROCESS_SET_QUOTA | PROCESS_TERMINATE, only the child just created.
        process=self.k.OpenProcess(0x100|0x1,False,pid)
        if not process:
            raise OSError("child_open_failed")
        try:
            if not self.k.AssignProcessToJobObject(self.handle,process):
                raise OSError("job_assignment_failed")
        finally:
            self.k.CloseHandle(process)
    def close(self):
        if self.handle:
            self.k.CloseHandle(self.handle)
            self.handle=None
    def __enter__(self):
        return self
    def __exit__(self,*args):
        self.close()

def run_bounded(command, *, timeout=60, memory_mb=256,cpu_percent=10,stop=None,payload=b""):
    """Called only with a trusted, fixed local command from the service host.
    If the job cannot be applied, the child never receives the start permit.
    Timeout or host exit affects only this PDV child, not camera/ERP processes.
    """
    if os.name!="nt":
        raise OSError("windows_required")
    if not isinstance(payload,bytes) or len(payload)>4096:
        raise ValueError("invalid_child_payload")
    if not 10<=timeout<=120:
        raise ValueError("invalid_timeout")
    with Job(memory_mb=memory_mb,cpu_percent=cpu_percent) as job:
        child=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,shell=False,close_fds=True,
            creationflags=subprocess.BELOW_NORMAL_PRIORITY_CLASS|subprocess.CREATE_NO_WINDOW)
        try:
            job.assign(child.pid)
            child.stdin.write(b"1"+payload)
            child.stdin.close()
            deadline=monotonic()+timeout
            while child.poll() is None:
                if stop is not None and stop.is_set():
                    job.close()
                    child.wait(timeout=5)
                    return 2
                remaining=deadline-monotonic()
                if remaining<=0:
                    raise subprocess.TimeoutExpired(command,timeout)
                try:
                    return child.wait(timeout=min(0.5,remaining))
                except subprocess.TimeoutExpired:
                    continue
            return child.returncode
        except BaseException:
            job.close()
            if child.poll() is None:
                child.kill()
            child.wait()
            raise
        finally:
            if child.stdin and not child.stdin.closed:
                child.stdin.close()

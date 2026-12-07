"""Local supervisor primitive; not registered with Windows SCM.
The installer must enforce one trusted host per module, protected paths,
service-account isolation and signature verification before calling run().
"""
from pathlib import Path
from threading import Event
import sys
from windows_job import run_bounded
from supervisor import supervise

def run(directory,stop:Event,report):
    private=Path(directory).resolve(strict=True)
    script=Path(__file__).with_name("windows_child.py").resolve(strict=True)
    executable=Path(sys.executable).resolve(strict=True)
    def cycle():
        result=run_bounded([str(executable),"-E",str(script),str(private)],
            timeout=60,memory_mb=256,cpu_percent=10,stop=stop)
        if stop.is_set():
            return {"state":"stopped"}
        if result!=0:
            raise RuntimeError("child_cycle_failed")
        return {"state":"worker_cycle_finished"}
    supervise(cycle,stop,report=report,poll=30)

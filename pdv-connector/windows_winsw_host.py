"""Foreground PDV host managed by the already signed WinSW service wrapper."""
import os
import signal
import sys
from pathlib import Path
from threading import Event, Lock, Thread

def main():
    if os.name != "nt" or len(sys.argv) != 2:
        return 2
    from windows_host import run
    from windows_pipe import serve, resolve_service_sid
    from windows_job import run_bounded
    private = Path(sys.argv[1]).resolve(strict=True)
    helper = Path(__file__).with_name("windows_provision_child.py").resolve(strict=True)
    stop = Event()
    failed = Event()
    lock = Lock()
    def request_stop(*_):
        stop.set()
    signal.signal(signal.SIGINT, request_stop)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, request_stop)
    signal.signal(signal.SIGTERM, request_stop)
    def handoff(payload):
        if not lock.acquire(timeout=2):
            return b"NO"
        try:
            result = run_bounded([sys.executable, "-E", "-s", str(helper), str(private)],
                                 timeout=60, stop=stop, payload=payload)
            return b"OK" if result == 0 else b"NO"
        finally:
            lock.release()
    def provision():
        try:
            serve(stop, handoff, resolve_service_sid())
        except Exception:
            print("pdv_pipe_host_failed", file=sys.stderr, flush=True)
            failed.set()
            stop.set()
    pipe = Thread(target=provision, daemon=True)
    pipe.start()
    try:
        run(private, stop, lambda _: None, lock)
    except Exception:
        print("pdv_supervisor_failed", file=sys.stderr, flush=True)
        failed.set()
    finally:
        stop.set()
        pipe.join(timeout=8)
    return 1 if failed.is_set() or pipe.is_alive() else 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        print("pdv_host_start_failed", file=sys.stderr, flush=True)
        sys.exit(1)

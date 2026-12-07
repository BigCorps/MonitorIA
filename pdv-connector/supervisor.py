"""Bounded restart loop for an independent PDV worker.
This is a supervisor primitive, not yet registered with Windows SCM.
A process host must enforce hard deadlines/Job Object limits and single instance.
"""
from threading import Event
from time import monotonic

def supervise(cycle, stop: Event, *, report=lambda status:None, poll=30, maximum_backoff=300, clock=monotonic):
    if not 10<=poll<=300 or not poll<=maximum_backoff<=900:
        raise ValueError("invalid_interval")
    failures=0
    while not stop.is_set():
        started=clock()
        try:
            status=cycle()
            failures=0
            report(status)
            delay=poll
        except Exception:
            failures=min(failures+1,8)
            # Do not leak exception text (can contain DSN or sensitive values).
            report({"state":"retrying","failures":failures})
            delay=min(maximum_backoff,poll*2**(failures-1))
        if stop.wait(max(1,delay-(clock()-started))):
            break

def drain(store,transport,revision,authorize,limit=20):
    from transport import deliver_one
    if type(limit) is not int or not 1<=limit<=50:
        raise ValueError("invalid_batch")
    count=0
    for _ in range(limit):
        if not authorize() or not deliver_one(store,transport,revision,authorized=True):
            break
        count+=1
    return count

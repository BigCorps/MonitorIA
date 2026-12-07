"""One isolated PDV child cycle. No access until host applies Job Object limits."""
import sys

def main():
    # Do not instantiate the worker or open Firebird before this permit.
    if sys.stdin.buffer.read(1)!=b"1":
        return 2
    if len(sys.argv)!=2:
        return 2
    from windows_vault import Vault
    from local_policy import load_policy
    from windows_worker import Worker
    worker=None
    try:
        directory=sys.argv[1]
        branch,start,base=load_policy(Vault(directory))
        worker=Worker(directory,branch,start,base)
        worker.cycle()
        return 0
    except Exception:
        # Never write credentials, DSN or exception text.
        return 1
    finally:
        if worker is not None and worker.store is not None:
            worker.store.close()

if __name__=="__main__":
    sys.exit(main())

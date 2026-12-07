"""Run provisioning in a bounded child; credentials travel only via stdin."""
import sys
def main():
    if sys.stdin.buffer.read(1)!=b"1" or len(sys.argv)!=2:return 2
    from local_handoff import MAX_HANDOFF
    from windows_provision import handler
    payload=sys.stdin.buffer.read(MAX_HANDOFF+1)
    if not 0<len(payload)<=MAX_HANDOFF:return 2
    return 0 if handler(sys.argv[1])(payload)==b"OK" else 1
if __name__=="__main__":
    try:sys.exit(main())
    except Exception:sys.exit(1)

"""Local-only client. No passwords or module token in command arguments."""
import sys
import json
import getpass
from windows_pipe import send
from local_handoff import MAX_HANDOFF,parse_identity

def main():
    if sys.argv[1:]==["enroll"]:
        data=sys.stdin.buffer.read(MAX_HANDOFF+1)
        parse_identity(data)
    elif sys.argv[1:]==["configure-database"]:
        if not sys.stdin.isatty():return 2
        base=input("Endereço da MonitorIA (HTTPS): ").strip()
        user=input("Usuário Firebird somente leitura: ").strip()
        password=getpass.getpass("Senha Firebird: ")
        data=json.dumps({"action":"configure_database","baseUrl":base,"user":user,"password":password},separators=(",",":")).encode()
    else:return 2
    send(data)
    return 0

if __name__=="__main__":
    try:sys.exit(main())
    except Exception:
        print("Não foi possível concluir a vinculação local.",file=sys.stderr)
        sys.exit(1)

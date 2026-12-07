"""Read-only discovery for the first Syndata pilot; no sale data or secrets exported."""
import argparse
import getpass
import json
import sys

SCHEMA_SQL = """
SELECT TRIM(r.RDB$RELATION_NAME), TRIM(f.RDB$FIELD_NAME),
       f.RDB$FIELD_POSITION, d.RDB$FIELD_TYPE, d.RDB$FIELD_SUB_TYPE,
       d.RDB$FIELD_SCALE, d.RDB$FIELD_LENGTH
FROM RDB$RELATIONS r
JOIN RDB$RELATION_FIELDS f ON f.RDB$RELATION_NAME = r.RDB$RELATION_NAME
JOIN RDB$FIELDS d ON d.RDB$FIELD_NAME = f.RDB$FIELD_SOURCE
WHERE COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0
ORDER BY r.RDB$RELATION_NAME, f.RDB$FIELD_POSITION
"""
KEY_SQL = """
SELECT TRIM(c.RDB$RELATION_NAME), TRIM(c.RDB$CONSTRAINT_TYPE),
       TRIM(c.RDB$CONSTRAINT_NAME), TRIM(s.RDB$FIELD_NAME), s.RDB$FIELD_POSITION
FROM RDB$RELATION_CONSTRAINTS c
JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = c.RDB$INDEX_NAME
JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = c.RDB$RELATION_NAME
WHERE COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0
AND c.RDB$CONSTRAINT_TYPE IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
ORDER BY c.RDB$RELATION_NAME, c.RDB$CONSTRAINT_NAME, s.RDB$FIELD_POSITION
"""

def collect(cursor):
    cursor.execute("SELECT RDB$GET_CONTEXT('SYSTEM', 'ENGINE_VERSION') FROM RDB$DATABASE")
    version = str(cursor.fetchone()[0]).strip()
    cursor.execute(SCHEMA_SQL)
    fields = [dict(zip(("relation", "field", "position", "type", "subtype", "scale", "length"), row))
              for row in cursor.fetchall()]
    cursor.execute(KEY_SQL)
    keys = [dict(zip(("relation", "kind", "constraint", "field", "position"), row))
            for row in cursor.fetchall()]
    return {"format": 1, "engine_version": version, "fields": fields, "keys": keys}

def diagnose(args, password):
    if args.user.strip().upper() in {"SYSDBA", "RDB$ADMIN"}:
        raise ValueError("Use a dedicated restricted account")
    if args.driver == "legacy":
        import fdb
        con = fdb.connect(dsn=f"{args.host}/{args.port}:{args.database}",
                          user=args.user, password=password, charset=args.charset)
        try:
            con.begin(fdb.ISOLATION_LEVEL_READ_COMMITED_RO)
            try:
                return collect(con.cursor())
            finally:
                con.rollback()
        finally:
            con.close()
    from firebird.driver import connect, tpb, Isolation, TraAccessMode
    con = connect(f"{args.host}/{args.port}:{args.database}", user=args.user,
                  password=password, charset=args.charset)
    try:
        tx = con.transaction_manager(tpb(Isolation.READ_COMMITTED_RECORD_VERSION,
                                       lock_timeout=3, access_mode=TraAccessMode.READ))
        tx.begin()
        try:
            return collect(tx.cursor())
        finally:
            tx.rollback()
    finally:
        con.close()

def main():
    p = argparse.ArgumentParser(description="Diagnóstico local, somente metadados")
    p.add_argument("--host", default="localhost")
    p.add_argument("--port", type=int, default=3050)
    p.add_argument("--database", required=True)
    p.add_argument("--user", required=True)
    p.add_argument("--charset", default="UTF8")
    p.add_argument("--driver", choices=["legacy", "modern"], required=True)
    args = p.parse_args()
    if not 1 <= args.port <= 65535:
        p.error("Porta inválida")
    if not sys.stdin.isatty():
        p.error("Execute em terminal interativo para inserir a senha com segurança")
    try:
        report = diagnose(args, getpass.getpass("Senha do banco (não será salva): "))
    except Exception as exc:
        print("Falha no diagnóstico: " + type(exc).__name__ + ". Verifique conexão, versão e permissões.", file=sys.stderr)
        return 1
    print(json.dumps(report, ensure_ascii=True, indent=2))
    return 0

if __name__ == "__main__":
    sys.exit(main())

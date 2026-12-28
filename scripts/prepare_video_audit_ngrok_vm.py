"""Create root-only credentials for the temporary, synthetic-only VM lab."""
import argparse
import getpass
import json
import os
import re
import sys
import tempfile
import time
import warnings
from pathlib import Path
from uuid import UUID


HOST = "voting-immovable-sprout.ngrok-free.dev"
ORIGIN = "https://" + HOST
CONFIG_DIR = Path("/etc/monitoria-audit-synthetic")
STATE_DIR = "/var/lib/monitoria-audit-synthetic"
CLIENT_ID = "audit-monitoria-synthetic-bp"


def secret(prompt, pattern):
    # Never fall back to echoed stdin when getpass cannot secure the terminal.
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        value = getpass.getpass(prompt)
    if not re.fullmatch(pattern, value):
        raise ValueError("Valor inválido. Nenhuma credencial foi exibida.")
    return value


def ngrok_config(token):
    return ("version: 3\nagent:\n"
            f"  authtoken: {json.dumps(token)}\n"
            "  web_addr: false\n"
            "  inspect_db_size: -1\n"
            "  log: false\n"
            "  update_check: false\n"
            "  crl_url: https://crl.ngrok-agent.com/ngrok.crl\n")


def traffic_policy(run_id):
    prefix = f"/audit-synthetic/{UUID(run_id)}/"
    return {"on_http_request": [{
        "expressions": [f"!req.url.path.startsWith({json.dumps(prefix)})"],
        "actions": [{"type": "deny", "config": {"status_code": 404}}],
    }]}


def service_config(run_id, organization_id, principal_id, client_secret, broker_token, expires):
    if client_secret == broker_token:
        raise ValueError("Use credenciais distintas para o cliente OAuth e o broker.")
    return dict(origin=ORIGIN, approved_host=HOST, run_id=str(UUID(run_id)),
                organization_id=str(UUID(organization_id)), principal_id=str(UUID(principal_id)),
                client_id=CLIENT_ID, client_secret=client_secret, broker_token=broker_token,
                path=STATE_DIR, port=47532, expires=expires, first_access_ttl=10, access_ttl=1800)


def write_private(path, content, *, same_ok=False):
    """Publish atomically without overwriting a credential or following a symlink."""
    if path.exists() or path.is_symlink():
        if same_ok and not path.is_symlink() and path.is_file():
            stat = path.stat()
            if stat.st_uid == os.geteuid() and stat.st_mode & 0o077 == 0 and path.read_text() == content:
                return
        raise FileExistsError("Já existe uma configuração. Nenhum arquivo foi sobrescrito.")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temporary, path, follow_symlinks=False)
        dir_fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description="Preparação local do laboratório sintético")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("ngrok-token")
    fixture = sub.add_parser("fixture")
    for name in ("run-id", "organization-id", "principal-id"):
        fixture.add_argument("--"+name, type=UUID, required=True)
    args = parser.parse_args()
    if os.geteuid() != 0:
        sys.exit("Execute na VM com sudo, em um terminal interativo.")
    if CONFIG_DIR.resolve() != CONFIG_DIR or not CONFIG_DIR.is_dir():
        sys.exit("O diretório de configuração precisa existir com root:root e modo 0700.")
    config_stat = CONFIG_DIR.stat()
    if (config_stat.st_uid, config_stat.st_gid, config_stat.st_mode & 0o777) != (0, 0, 0o700):
        sys.exit("O diretório de configuração precisa existir com root:root e modo 0700.")

    try:
        if args.command == "ngrok-token":
            if (CONFIG_DIR / "ngrok.yml").exists() or (CONFIG_DIR / "ngrok.yml").is_symlink():
                raise FileExistsError("Já existe uma configuração do ngrok.")
            token = secret("Authtoken dedicado do ngrok: ", r"[A-Za-z0-9_-]{20,512}")
            write_private(CONFIG_DIR / "ngrok.yml", ngrok_config(token))
            print("Configuração do conector criada com modo 0600.")
        else:
            if (CONFIG_DIR / "service.json").exists() or (CONFIG_DIR / "service.json").is_symlink():
                raise FileExistsError("Já existe uma configuração do laboratório.")
            client = secret("Segredo do cliente OAuth sintético: ", r"[A-Za-z0-9_-]{43,512}")
            broker = secret("Credencial distinta do broker sintético: ", r"[A-Za-z0-9_-]{43,512}")
            run = str(args.run_id)
            config = service_config(run, str(args.organization_id), str(args.principal_id),
                                    client, broker, int(time.time()+7200))
            write_private(CONFIG_DIR / "ngrok-policy.json",
                          json.dumps(traffic_policy(run), indent=2)+"\n", same_ok=True)
            write_private(CONFIG_DIR / "service.json", json.dumps(config, indent=2)+"\n")
            print("Laboratório sintético configurado com validade a partir deste momento: duas horas.")
    except (OSError, ValueError, getpass.GetPassWarning):
        # Never echo supplied values or an exception containing configuration.
        sys.exit("Preparação interrompida. Confira o terminal, os valores fornecidos e os arquivos existentes.")


if __name__ == "__main__":
    main()

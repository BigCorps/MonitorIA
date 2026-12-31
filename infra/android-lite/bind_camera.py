"""One-shot local binding. Runs in the paired Agent's network namespace."""

import json
import os
import pwd
import re
import socket
import sys
import subprocess
import uuid
from pathlib import Path

from gateway import LO_ALIAS, UUID, check_file, check_port, load_config, private


def ipc(endpoint, command, payload):
    trace = str(uuid.uuid4())
    request = {"protocol": 1, "id": trace, "token": endpoint["token"],
               "command": command, "payload": payload}
    with socket.create_connection(("127.0.0.1", endpoint["port"]), timeout=120) as sock:
        sock.sendall(json.dumps(request).encode() + b"\n")
        with sock.makefile("rb") as response:
            line = response.readline(1 << 20)
    if not line.endswith(b"\n"):
        raise ValueError
    result = json.loads(line)
    if result.get("protocol") != 1 or result.get("id") != trace or result.get("ok") is not True:
        raise ValueError
    return result["data"]


def decode_frame(source, executable):
    # Only a small luma sample reaches RAM. No frame is saved or logged.
    process = subprocess.run([executable, "-nostdin", "-loglevel", "error", "-rtsp_transport", "tcp",
                              "-i", source, "-frames:v", "1", "-vf", "scale=32:18,format=gray",
                              "-f", "rawvideo", "-"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=25, check=True,
                             env={"LD_LIBRARY_PATH": str(Path(executable).parent / "lib")})
    if len(process.stdout) != 32 * 18 or max(process.stdout) < 20:
        raise ValueError


def attach(call, spec, apply, probe):
    target = spec["cameraId"]
    port = spec["port"]

    def can_bind():
        cameras = [c for c in call("camera.list", {})["cameras"] if c["id"] == target]
        if len(cameras) != 1 or cameras[0]["rtspConfigured"] is not False or cameras[0]["running"] is not False:
            raise ValueError

    status = call("status", {})
    if status["paired"] is not True or status["unauthorized"] is not False:
        raise ValueError
    can_bind()
    # Explicit local IPC avoids runtime overrides of manual discovery and
    # binding by list order. The only allowed source is this channel's port.
    source = f"rtsp://{LO_ALIAS}:{port}/stream0"
    probe(source)
    if not apply:
        return
    can_bind()
    result = call("camera.set-rtsp", {"cameraId": target, "rtspUrl": source})
    if result["cameraId"] != target or result["configured"] is not True:
        raise ValueError
    cameras = [c for c in call("camera.list", {})["cameras"] if c["id"] == target]
    if len(cameras) != 1 or cameras[0]["rtspConfigured"] is not True:
        raise ValueError


def main(namespace, channel, mode):
    if (not re.fullmatch(UUID, namespace) or not re.fullmatch("[1-8]", channel)
            or mode not in {"check", "apply"} or os.geteuid() != 0):
        raise ValueError
    if not os.path.samefile("/proc/self/ns/net", "/run/netns/mc-" + namespace):
        raise ValueError
    cfg = load_config(Path("/etc/monitoria-lite") / namespace, namespace)
    # Use the existing provisioner's Linux account mapping, not a second inventory.
    sys.path.insert(0, "/usr/local/lib/monitoria-cloud")
    from cloudctl import ROOT, validate
    inventory = validate(json.loads((ROOT / "inventory.json").read_text()))
    row, = [entry for entry in inventory["installations"] if entry["installationId"] == namespace]
    bind_verified(namespace, channel, mode, cfg, row)


def bind_verified(namespace, channel, mode, cfg, row, *, runtime_check=None):
    from cloudctl import linux_user, BIN, is_lite, verify_agent_runtime
    verify = verify_agent_runtime if runtime_check is None else runtime_check
    if (mode not in {"check", "apply"} or row["installationId"] != namespace
            or cfg["namespaceId"] != namespace or os.geteuid() != 0
            or not os.path.samefile("/proc/self/ns/net", "/run/netns/mc-" + namespace)):
        raise ValueError
    spec = cfg["channels"][channel]
    if (not is_lite(row) or not verify(row["agentRuntime"])
            or cfg["bind"] != f"10.254.{row['networkSlot']}.2"
            or cfg["port"] != row["sources"][0]["ingressPort"]):
        raise ValueError
    account = pwd.getpwnam(linux_user(namespace))
    if account.pw_uid == 0 or account.pw_gid == 0:
        raise ValueError
    os.setgroups([])
    os.setgid(account.pw_gid)
    os.setuid(account.pw_uid)
    with private(Path("/var/lib/monitoria-cloud") / namespace / "state" / "ipc.json") as f:
        check_file(f)
        endpoint = json.loads(f.read(8192))
    if (endpoint["host"] != "127.0.0.1" or endpoint["transport"] != "tcp"
            or not re.fullmatch(r"[A-Za-z0-9+/]{43}=", endpoint["token"])):
        raise ValueError
    check_port(endpoint["port"])
    attach(lambda cmd, data: ipc(endpoint, cmd, data), spec, mode == "apply",
           lambda url: decode_frame(url, str(Path(BIN) / "ffmpeg" / "ffmpeg")))
    print("Vínculo salvo. Confira a captura no painel." if mode == "apply" else "Imagem validada. Vínculo pendente.")


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Exception:
        sys.exit("Confira o isolamento, a câmera autorizada, o fluxo ativo e o estado do vínculo.")

"""Offline workbench only. Launch an unpaired, pinned test bundle twice."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bind_camera import ipc
from inference import AGENT_SHA


def probe(bundle, state):
    env = {"PATH": "/usr/bin:/bin", "HOME": str(state),
           "MONITORIA_CONFIG_DIR": str(state), "MONITORIA_LOG_LEVEL": "error"}
    endpoint = state / "ipc.json"
    if endpoint.exists():
        raise ValueError
    with subprocess.Popen([shutil.which("node"), str(bundle), "service"], cwd=state, env=env,
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as child:
        try:
            for _ in range(120):
                if endpoint.is_file() or child.poll() is not None:
                    break
                time.sleep(.1)
            if (not endpoint.is_file() or endpoint.is_symlink() or endpoint.stat().st_mode & 0o077 or
                    endpoint.stat().st_size > 8192):
                raise ValueError
            info = json.loads(endpoint.read_bytes())
            if info["host"] != "127.0.0.1" or info["transport"] != "tcp":
                raise ValueError
            status = ipc(info, "status", {})
            if status["paired"] is not False or status["version"] != "1.0.6":
                raise ValueError
            if ipc(info, "camera.list", {})["cameras"] != []:
                raise ValueError
        finally:
            child.terminate()
            try:
                child.wait(timeout=8)
            except subprocess.TimeoutExpired:
                child.kill()
                raise
        if child.returncode != 0:
            raise ValueError


if __name__ == "__main__":
    bundle = Path(sys.argv[1]).resolve(strict=True)
    if hashlib.sha256(bundle.read_bytes()).hexdigest() != AGENT_SHA:
        sys.exit("Versão de laboratório divergente.")
    with tempfile.TemporaryDirectory() as state:
        for _ in range(2):
            probe(bundle, Path(state))
    print("Agent de laboratório sem pareamento. IPC e reinício aprovados.")

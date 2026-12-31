#!/usr/bin/python3 -IB
"""Offline, read-only planning for a NEW two-camera Lite installation.

Python 3.9+ for diagnosis (the gateway itself requires Python 3.11+).
Never import installed service code or invoke cloudctl health/firewall.
Only the explicitly requested DNS/TLS check can contact the network.
"""
import argparse
import datetime
import hashlib
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import ssl
import stat
import subprocess
import sys
from pathlib import Path

GIB = 1024 ** 3
MIB = 1024 ** 2
CLOSURE_FLOOR = 22 * GIB + 65536
HOST = "vm-monitoria-cloud-01.vps.datavirtua.com.br"
RUNTIME = "cloud-ordinary-976ec26b"
PIN = "976ec26b8add8b7f2d2738525c8fc94075499a420752ca8b5bc45fe26bd6865d"
ARCHIVE_PIN = "13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e"
BIN = Path("/opt/monitoria-cloud")
ETC = Path("/etc/monitoria-cloud")
VOLUMES = Path("/var/lib/monitoria-cloud-volumes")
PATH = "/usr/sbin:/usr/bin:/sbin:/bin"
UID = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(64, "Parâmetros inválidos. Consulte --help. Não informe segredos.\n")


def options(args):
    p = Parser(description="Diagnóstico local sem alterações. Saída JSON sem identificadores.",
               allow_abbrev=False)
    p.add_argument("--slot", type=int, default=23)
    p.add_argument("--port", type=int, default=21023)
    p.add_argument("--namespace-id", help="UUID proposto para a rede, opcional")
    p.add_argument("--kbps", type=int, nargs=2, metavar=("CAIXA", "ENTRADA"))
    p.add_argument("--volume-gib", type=int, help="Tamanho da nova imagem. Padrão calculado para os dois canais")
    p.add_argument("--other-growth-gib", type=int, help="Outras gravações previstas no disco dos volumes")
    p.add_argument("--gateway-host", help="Opt-in para consulta DNS do subdomínio da MonitorIA")
    p.add_argument("--test-tls", action="store_true", help="Testar TLS 1.2 na entrada local publicada")
    a = p.parse_args(args)
    if (not 1 <= a.slot <= 200 or not 21000 <= a.port <= 21999 or
            (a.volume_gib is not None and not 2 <= a.volume_gib <= 4096) or
            (a.kbps is not None and not all(1 <= x <= 100000 for x in a.kbps)) or
            (a.namespace_id is not None and not re.fullmatch(UID, a.namespace_id)) or
            (a.other_growth_gib is not None and not 0 <= a.other_growth_gib <= 100000) or
            (a.gateway_host is not None and not re.fullmatch(
                r"[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.monitoria\.cam", a.gateway_host)) or
            (a.test_tls and not a.gateway_host)):
        p.error("")
    return a


def attempt(fn, *args):
    try:
        return fn(*args)
    except (OSError, ValueError, KeyError, TypeError, IndexError, UnicodeError,
            subprocess.SubprocessError, AttributeError, RecursionError):
        return None


def command(*argv):
    # Fixed operators only. No shell, no user environment or error text in reports.
    exe = shutil.which(argv[0], path=PATH)
    if not exe:
        return None
    result = subprocess.run([exe, *argv[1:]], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=4, env={"PATH": PATH, "LC_ALL": "C"})
    if result.returncode or len(result.stdout) > 4 * MIB:
        return None
    return result.stdout.decode("utf-8").strip()


def regular(path, private=False):
    handle = open(path, "rb", opener=lambda n, f: os.open(n, f | os.O_NONBLOCK | os.O_NOFOLLOW))
    st = os.fstat(handle.fileno())
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & (0o077 if private else 0o022):
        handle.close()
        raise ValueError
    return handle


def metadata(path, private=False):
    with regular(path, private) as handle:
        raw = handle.read(2 * MIB + 1)
    if len(raw) > 2 * MIB:
        raise ValueError

    def distinct(entries):
        obj = dict(entries)
        if len(obj) != len(entries):
            raise ValueError
        return obj
    return json.loads(raw, object_pairs_hook=distinct)


def inspect_binary(path, expected, markers=()):
    digest = hashlib.sha256()
    hits = [False] * len(markers)
    tail = b""
    with regular(path) as f:
        info = os.fstat(f.fileno())
        if not info.st_mode & 0o111 or info.st_size > 512 * MIB:
            raise ValueError
        while True:
            block = f.read(MIB)
            if not block:
                break
            digest.update(block)
            if markers:
                data = tail + block
                hits = [ok or marker in data for ok, marker in zip(hits, markers)]
                tail = data[-128:]
    return digest.hexdigest() == expected, all(hits)


def media_artifacts():
    base = BIN / "agent-1.0.6"
    receipt = metadata(base / ".verified.json")
    return receipt["archiveSha256"] == ARCHIVE_PIN and all(
        inspect_binary(base / file, receipt["files"][file])[0] for file in ("ffmpeg/ffmpeg", "ffmpeg/ffprobe"))


def disk(path):
    info = os.statvfs(path)
    if not path.is_dir() or info.f_flag & os.ST_RDONLY:
        raise ValueError
    return path.stat().st_dev, info.f_bavail * info.f_frsize


def min_volume_gib(kbps):
    """Two new streams, 31h archive + 35min spool, 20% media margin, 10% filesystem."""
    return _volume_gib(kbps, 30)


def _volume_gib(kbps, hours):
    # Same overlap, extraction spool, media, filesystem and journal margins.
    hour = sum(kbps) * 450000
    media = (hour * ((hours + 1) * 60 + 35) * 6 + 299) // 300
    need = 22 * GIB + 65536 + 128 * MIB + GIB + media
    return (need * 10 + 9 * GIB - 1) // (9 * GIB)


def forecast(a, root, host, volume):
    """Group by filesystem. A newly preallocated image includes its own reserves."""
    rates = a.kbps or [1024, 1024]
    hour = sum(rates) * 450000
    minimum = min_volume_gib(rates)
    size = (a.volume_gib or minimum) * GIB
    extra = (a.other_growth_gib or 0) * GIB
    groups = {}
    for label, sample, reserve, growth in [
            ("root", root, 24 * GIB, 0),
            ("host", host, 20 * GIB, 0),
            ("volumes", volume, 20 * GIB, size + extra)]:
        if sample is None:
            continue
        dev, available = sample
        group = groups.setdefault(dev, {"uses": [], "freeBytes": available, "reserveBytes": 0, "growthBytes": 0})
        group["uses"].append(label)
        group["freeBytes"] = min(available, group["freeBytes"])
        group["reserveBytes"] = max(reserve, group["reserveBytes"])
        group["growthBytes"] += growth
    for group in groups.values():
        group["remainingAboveReserveBytes"] = group["freeBytes"] - group["reserveBytes"] - group["growthBytes"]
        group["shortfallBytes"] = max(0, -group["remainingAboveReserveBytes"])
        group["requiredFreeBytes"] = group["reserveBytes"] + group["growthBytes"]
    fits = all(g["remainingAboveReserveBytes"] >= 0 for g in groups.values())
    return {"kbps": rates, "assumedRates": a.kbps is None, "archive30hBytes": 30 * hour,
            "overlapBytes": hour, "clip35minBytes": hour * 35 // 60, "mediaMarginPercent": 20,
            "filesystemMarginPercent": 10, "workingBytes": GIB, "closureFloorBytes": CLOSURE_FLOOR,
            "journalsBytes": 128 * MIB, "otherGrowthBytes": extra, "newVolumeBytes": size,
            "minimumVolumeGiB": minimum, "filesystems": list(groups.values()),
            "hostFits": fits if not fits or all((root, host, volume)) else None,
            "volumeFits": minimum * GIB <= size <= 4096 * GIB}


def memory():
    entries = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
    available = int(entries["MemAvailable"].split()[0]) * 1024
    ceiling = Path("/sys/fs/cgroup/memory.max")
    if ceiling.is_file():
        limit = ceiling.read_text().strip()
        if limit != "max":
            current = int(ceiling.with_name("memory.current").read_text())
            available = min(available, max(0, int(limit) - current))
    return available


def cpu_capacity():
    cores = len(os.sched_getaffinity(0))
    quota = Path("/sys/fs/cgroup/cpu.max")
    if quota.is_file():
        limit, period = quota.read_text().split()
        if limit != "max" and int(period) > 0:
            return min(cores, int(limit) / int(period))
    return cores


def inventory_free(data, a):
    rows = data["installations"]
    if not isinstance(rows, list) or not rows:
        raise ValueError
    seen_ids, slots, ports = set(), set(), set()
    for row in rows:
        name, slot = row["installationId"], row["networkSlot"]
        if (not re.fullmatch(UID, name) or name in seen_ids or slot in slots or
                type(slot) is not int or not 1 <= slot <= 200):
            raise ValueError
        slots.add(slot)
        seen_ids.add(name)
        source, = row["sources"]
        if "ingestMode" in source or "ingressPort" in source:
            port = source["ingressPort"]
            if type(port) is not int or port in ports:
                raise ValueError
            ports.add(port)
    return (a.port not in ports, a.slot not in slots,
            None if a.namespace_id is None else a.namespace_id not in seen_ids)


def free_port(port):
    # No probing, connection or bind. Include wildcard, loopback and IPv6 listeners.
    for version in ("tcp", "tcp6"):
        for line in Path("/proc/net", version).read_text().splitlines()[1:]:
            parts = line.split()
            if parts[3] == "0A" and int(parts[1].split(":")[1], 16) == port:
                return False
    return True


def absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return True
    return False


def firewall(port):
    filters = command("nft", "list", "table", "inet", "monitoria_cloud")
    nat = command("nft", "list", "table", "ip", "monitoria_cloud_nat")
    if filters is None or nat is None:
        return None
    return (len(re.findall(r"policy drop;", filters)) >= 2,
            not re.search(r"\bdport\s+" + str(port) + r"\b", nat))


def network(a):
    if not a.gateway_host:
        return None, None
    records = socket.getaddrinfo(a.gateway_host, a.port, type=socket.SOCK_STREAM)
    resolved = {ipaddress.ip_address(record[4][0]) for record in records}
    local = {ipaddress.ip_address(addr["local"]) for link in json.loads(command("ip", "-j", "-4", "addr", "show"))
             for addr in link["addr_info"]}
    if len(resolved) != 1 or not resolved <= local or not next(iter(resolved)).is_global:
        return False, None
    if not a.test_tls:
        return True, None
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.load_default_certs()
    ctx.minimum_version = ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    try:
        with socket.create_connection((str(next(iter(resolved))), a.port), timeout=4) as raw:
            with ctx.wrap_socket(raw, server_hostname=a.gateway_host):
                return True, True
    except ssl.SSLError:
        return True, False
    except OSError:
        # DNAT in prerouting may only serve an external client.
        return True, None


def tls_checks(a):
    # Bound resolver time even if DNS is broken. No fallback to another origin.
    def expired(*_):
        raise TimeoutError
    previous = signal.signal(signal.SIGALRM, expired)
    try:
        signal.alarm(10)
        return network(a)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)


def namespace_free(identity):
    if not identity:
        return None
    return all(absent(path) for path in (
        Path("/run/netns") / ("mc-" + identity), ETC / identity, VOLUMES / (identity + ".img"),
        Path("/var/lib/monitoria-cloud") / identity, Path("/etc/monitoria-lite") / identity,
        Path("/etc/systemd/system") / ("monitoria-cloud-" + identity + ".target")))


def system_python():
    # The service uses this interpreter even when a different one runs this file.
    return int(command("/usr/bin/python3", "-IB", "-c",
                       "import sys;print(sys.version_info.major*100+sys.version_info.minor)")) >= 311


def controller_support():
    with regular(Path("/usr/local/lib/monitoria-cloud/cloudctl.py")) as f:
        code = f.read(512 * 1024)
    return all(x in code for x in (b"push_android_lite", b"prepare-lite-pair", b"lite_visit_size",
                                   b"MONITORIA_RUBI_CLOSURE_CAMERA_IDS", RUNTIME.encode()))


def diagnose(a):
    checks = {}
    checks["host"] = socket.gethostname() == HOST
    checks["linuxX64"] = sys.platform == "linux" and os.uname().machine == "x86_64"
    checks["pythonService311"] = attempt(system_python)
    for tool in ("ip", "nft", "systemctl", "mkfs.ext4", "fallocate", "blkid", "runuser"):
        checks["tool." + tool] = bool(shutil.which(tool, path=PATH))
    checks["systemd247"] = attempt(lambda: int(command("systemctl", "--version").split()[1]) >= 247)
    # A passive marker avoids activating the timedate D-Bus service. Other NTP
    # clients have different signals and need a separate operator check.
    sync = attempt(absent, Path("/run/systemd/timesync/synchronized"))
    checks["clockSyncMarker"] = True if sync is False else None
    checks["kernelIPv4Forwarding"] = attempt(lambda: Path("/proc/sys/net/ipv4/ip_forward").read_text().strip() == "1")
    checks["systemNamespace"] = attempt(lambda: os.path.samefile("/proc/self/ns/net", "/proc/1/ns/net"))
    checks["volumeDirectory"] = attempt(lambda: not absent(VOLUMES) and VOLUMES.is_dir() and not VOLUMES.is_symlink())
    host = attempt(disk, Path("/var/lib"))
    volume = attempt(disk, VOLUMES) if checks["volumeDirectory"] else None
    # Before bootstrap, nearest parent gives a provisional estimate, never a positive disk check.
    storage = forecast(a, attempt(disk, Path("/")), host, volume or host)
    storage["provisional"] = volume is None
    checks["diskAfterReserves"] = storage["hostFits"] if volume or storage["hostFits"] is False else None
    checks["volumeForPair"] = storage["volumeFits"]
    checks["ratesProvided"] = True if a.kbps else None
    checks["otherGrowthProvided"] = True if a.other_growth_gib is not None else None
    available = attempt(memory)
    cpus = attempt(cpu_capacity)
    loads = attempt(os.getloadavg)
    ratio = round(max(loads) / cpus, 4) if loads and cpus else None
    # Leave the existing 2 GiB admission floor after both service memory limits.
    allowance = (1024 + 192) * MIB
    checks["ramAfterServices"] = available >= 2 * GIB + allowance if available is not None else None
    checks["loadRatio"] = max(loads) <= .70 * cpus if ratio is not None else None
    inventory = attempt(metadata, ETC / "inventory.json", True)
    free = attempt(inventory_free, inventory, a) if inventory else None
    checks["portInventory"], checks["slotInventory"], checks["idInventory"] = free or (None,) * 3
    checks["namespaceUnused"] = attempt(namespace_free, a.namespace_id)
    checks["interfaceUnused"] = attempt(lambda: all(
        absent(Path("/sys/class/net") / (name + str(a.slot))) for name in ("mch", "mcn")))
    checks["portUnused"] = attempt(free_port, a.port)
    tables = attempt(firewall, a.port)
    checks["hostDropPolicies"], checks["noExactDnat"] = tables or (None, None)
    runtime = attempt(inspect_binary, BIN / ("agent-" + RUNTIME) / "monitoria-agent", PIN,
                      [b"MONITORIA_RUBI_CLOSURE_CAMERA_IDS", b".rubi-closure-v1", b"camera.set-rtsp"])
    checks["runtimeDigest"], checks["closureAndIpcMarkers"] = runtime or (None, None)
    checks["mediaReceipts"] = attempt(media_artifacts)
    checks["liteControllerMarkers"] = attempt(controller_support)
    checks["dnsMatchesLocalIPv4"], checks["tls12"] = attempt(tls_checks, a) or (None, None)
    failed = sorted(k for k, v in checks.items() if v is False)
    unknown = sorted(k for k, v in checks.items() if v is None)
    return {"schema": "monitoria.lite.preflight.v1",
            "utc": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "result": "blocked" if failed else ("incomplete" if unknown else "manual_review"),
            "ready": False, "storage": storage, "memoryAvailableBytes": available,
            "additionalServiceBudgetBytes": allowance, "memoryReserveBytes": 2 * GIB,
            "effectiveCpus": cpus, "maxLoadRatio": ratio,
            "checks": checks, "blocked": failed, "unknown": unknown,
            "manual": ["isolatedMount", "closureRuntime", "archive30h", "tenantIsolation",
                       "externalTlsAndroid", "twoChannelDecode", "r2Scope", "visitReview"]}


if __name__ == "__main__":
    try:
        report = diagnose(options(sys.argv[1:]))
        print(json.dumps(report, sort_keys=True, indent=2, allow_nan=False))
        sys.exit({"manual_review": 0, "incomplete": 2, "blocked": 3}[report["result"]])
    except Exception:
        sys.exit("Diagnóstico incompleto. Confira Linux e Python 3.9 ou mais recente.")

#!/usr/bin/python3 -IB
"""Isolated Lite profile for a NEW pair. No install, service or host firewall writes."""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "cloud-assisted")]
import cloudctl as cloud
import preflight_vm as p

SYSTEM = "/etc/systemd/system/"
PRIVATE = Path("/etc/monitoria-inference-lite")
DATA = Path("/var/lib/monitoria-cloud")
TOOLS = "/opt/monitoria-lite"
NODE = Path(TOOLS) / "node/bin/node"
AGENT = Path(TOOLS) / "agent.mjs"
AGENT_SHA = "a207218a8c2cf17d28abb7b713a97e002e5a8a2ac87415fe96b41d80a9431bf0"
RUNTIME = "inference-lite-v106-" + AGENT_SHA[:8]
GIB = p.GIB
OTHER = (1024 + 192 + 512) * p.MIB
MAX_STEAL = .10  # conservative initial pilot policy, not a provider SLA


def local_size(kbps):
    return p._volume_gib(kbps, 4)


def sparse_growth(device, entries):
    """Reserve all remaining holes of backing images on the root disk once."""
    seen = {}
    for entry in entries:
        path = Path(entry.read_text().rstrip("\n"))
        if not path.is_absolute():
            raise ValueError
        s = path.lstat()
        if not stat.S_ISREG(s.st_mode):
            raise ValueError
        if s.st_dev == device:
            seen[s.st_ino] = max(0, s.st_size - s.st_blocks * 512)
    return len(seen), sum(seen.values())


def image_growth():
    root = Path("/").stat().st_dev
    entries = []
    for loop in Path("/sys/block").iterdir():
        if re.fullmatch(r"loop[0-9]+", loop.name) and int((loop / "size").read_text()):
            entries.append(loop / "loop/backing_file")
    return sparse_growth(root, entries)


def counters():
    row = Path("/proc/stat").read_text().splitlines()[0].split()
    if row[0] != "cpu" or len(row) < 9:
        raise ValueError
    # guest and guest_nice already counted in user and nice.
    return sum(map(int, row[1:9])), int(row[8])


def steal():
    start, previous = counters()
    time.sleep(10)
    end, current = counters()
    if end <= start or not 0 <= current - previous <= end - start:
        raise ValueError
    return (current - previous) / (end - start)


def forecast(kbps, free, growth, extra, memory, cpus, loads, stolen, size=None):
    minimum = local_size(kbps)
    size = minimum if size is None else size
    margin = None if None in (free, growth, extra) else free - growth - extra - (24 + size) * GIB
    ratio = max(loads) / cpus if cpus and loads else None
    checks = {
        "disk": None if margin is None else margin >= 0,
        "minimumVolume": minimum <= size <= 4096,
        "load": None if ratio is None else ratio <= .70,
        "steal": None if stolen is None else 0 <= stolen < MAX_STEAL,
        "ram": None if memory is None else memory >= 2 * GIB + OTHER,
    }
    return dict(checks=checks, maxLoadRatio=ratio, stealRatio=stolen,
                minimumVolumeGiB=minimum, newVolumeGiB=size, rootMarginBytes=margin,
                localBytes2h=sum(kbps) * 450000 * 2, outageBytes2h=sum(kbps) * 450000 * 2,
                remoteBytes30h=sum(kbps) * 450000 * 30,
                rootReserveBytes=24 * GIB, sparseGrowthBytes=growth,
                extraGrowthBytes=extra, memoryAvailableBytes=memory, serviceBudgetBytes=OTHER)


def host_free():
    # The shared host profile deliberately supports one root filesystem only.
    dev, free = p.disk(Path("/"))
    for directory in (Path("/var/lib"), p.VOLUMES, DATA):
        if p.absent(directory):
            continue
        if directory.is_symlink() or p.disk(directory)[0] != dev:
            raise ValueError
    return free


def check(args):
    a = p.options(args)
    if not a.kbps or not a.namespace_id or a.gateway_host:
        raise ValueError
    stolen = p.attempt(steal)
    loops = p.attempt(image_growth)
    extra = a.other_growth_gib * GIB if a.other_growth_gib is not None else None
    report = forecast(a.kbps, p.attempt(host_free), None if loops is None else loops[1],
                      extra, p.attempt(p.memory), p.attempt(p.cpu_capacity), p.attempt(os.getloadavg),
                      stolen, a.volume_gib)
    checks = report["checks"]
    checks.update(newNamespace=p.attempt(p.namespace_free, a.namespace_id),
                  newProfile=p.attempt(p.absent, PRIVATE / a.namespace_id),
                  newPort=p.attempt(p.free_port, a.port),
                  newInterfaces=p.attempt(lambda: all(p.absent(Path("/sys/class/net") / (i + str(a.slot)))
                                                     for i in ("mch", "mcn"))),
                  runtime=p.attempt(agent_ok, RUNTIME), media=p.attempt(p.media_artifacts),
                  python311=p.attempt(p.system_python),
                  privateNodePresent=p.attempt(private_node_present), forward=p.attempt(forwarding),
                  hostNamespace=p.attempt(os.path.samefile, "/proc/self/ns/net", "/proc/1/ns/net"))
    report.update(ready=False, imageCount=None if loops is None else loops[0],
                  result="blocked" if False in checks.values() else
                  ("incomplete" if None in checks.values() else "manual_review"),
                  manual=["targetHost", "networkInventory", "firewall", "clock", "pinnedMedia",
                          "r2RestoreAndRetention", "sourceRelease", "journalContinuity",
                          "nodeDigestAndVersion", "peakLoad", "externalTLS", "pair"])
    return report


def trusted_path(path):
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError
    for parent in path.parents:
        d = parent.lstat()
        if not stat.S_ISDIR(d.st_mode) or d.st_uid or d.st_mode & 0o022:
            raise ValueError
    f = path.lstat()
    if (not stat.S_ISREG(f.st_mode) or f.st_uid or f.st_nlink != 1 or
            f.st_mode & 0o6022 or not (f.st_mode & 0o004)):
        raise ValueError


def private_node_present():
    # No unverified binary runs during the read-only host survey.
    trusted_path(NODE)
    return bool(NODE.lstat().st_mode & 0o001)


def node_ok(expected):
    if not private_node_present() or not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
        return False
    with p.regular(NODE) as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != expected:
            return False
    version = p.command(str(NODE), "--version")
    return bool(version and re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", version)
                and tuple(map(int, version[1:].split("."))) >= (22, 13, 0))


def agent_ok(runtime):
    if runtime != RUNTIME:
        return False
    trusted_path(AGENT)
    with p.regular(AGENT) as f:
        body = f.read(4 * p.MIB + 1)
    return (len(body) <= 4 * p.MIB and hashlib.sha256(body).hexdigest() == AGENT_SHA and
            all(m in body for m in (b"MONITORIA_RUBI_CLOSURE_CAMERA_IDS", b".rubi-closure-v1",
                                     b"camera.set-rtsp", b"MONITORIA_ORDINARY_PROFILE_SYNC")))


def forwarding():
    return Path("/proc/sys/net/ipv4/ip_forward").read_text().strip() == "1"


def validate(profile):
    cloud.strict(profile, ["installation", "wanInterface", "r2Host", "r2Bucket", "liteInstallationId", "siteId", "agentId"])
    row = profile["installation"]
    wan = profile["wanInterface"]
    if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9._-]{0,14}", wan) or wan.startswith(("lo", "mch", "mcn")):
        raise ValueError
    endpoint = profile["r2Host"]
    if not re.fullmatch(r"[0-9a-f]{32}\.r2\.cloudflarestorage\.com", endpoint):
        raise ValueError
    if row.get("agentRuntime") != RUNTIME:
        raise ValueError
    # Reuse Cloud's network validation on an in-memory copy. Keep the private
    # runtime on the actual profile and refuse it at the Cloud entry point.
    spec = {"installations": [row], "sshCidr": "1.1.1.1/32"}
    cloud._validate_inventory(_layout(row), local_size)
    if (not cloud.is_lite(row) or len(cloud.lite_pair(row["liteVisit"])) != 2 or
            {r["host"] for r in row["backend"]} != {"monitoria.cam", endpoint}):
        raise ValueError
    ids = [profile["liteInstallationId"], profile["siteId"], profile["agentId"],
           row["installationId"], row["organizationId"], *cloud.lite_pair(row["liteVisit"])]
    if (len(set(ids)) != 7 or not all(isinstance(v, str) and cloud.checked_uuid(v) for v in ids)
            or not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", profile["r2Bucket"])):
        raise ValueError
    return spec


def _layout(row):
    return {"installations": [{**row, "agentRuntime": cloud.LITE_RUNTIME}], "sshCidr": "1.1.1.1/32"}


def archive_unit(profile):
    row = profile["installation"]
    name, endpoint = row["installationId"], profile["r2Host"]
    state = DATA / name
    config = f"/etc/monitoria-cloud/{name}"
    user = cloud.linux_user(name)
    ips = next(b["addresses"] for b in row["backend"] if b["host"] == endpoint)
    return f"""[Unit]
Description=Private Lite archive
BindsTo=monitoria-cloud-network-{name}.service
After=monitoria-cloud-network-{name}.service
PartOf=monitoria-cloud-{name}.target
StartLimitIntervalSec=300
StartLimitBurst=5
[Service]
User={user}
Group={user}
UMask=0077
NetworkNamespacePath=/run/netns/mc-{name}
BindReadOnlyPaths={config}/hosts:/etc/hosts {config}/resolv.conf:/etc/resolv.conf
TemporaryFileSystem=/var/lib/monitoria-cloud:ro
BindReadOnlyPaths={state}/state/clip-buffer
BindPaths={state}/archive
ReadWritePaths={state}/archive
WorkingDirectory={state}/archive
LoadCredential=archive.json:/etc/monitoria-lite/{name}/archive.json
Environment=MONITORIA_LITE_TIMELINE={state}/state/clip-buffer
Environment=MONITORIA_LITE_ARCHIVE={state}/archive
Environment=MONITORIA_LITE_R2_HOST={endpoint}
Environment=MONITORIA_LITE_PAIR={','.join(cloud.lite_pair(row['liteVisit']))}
Environment=MONITORIA_LITE_RATES={','.join(map(str, row['liteVisit']['kbps']))}
Environment=MONITORIA_LITE_ORG={row['organizationId']}
UnsetEnvironment=NODE_OPTIONS NODE_PATH
ExecStart={NODE} {TOOLS}/archive.mjs run {name}
IPAddressDeny=any
IPAddressAllow={' '.join(ips)}
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
ProtectKernelLogs=yes
ProtectProc=invisible
InaccessiblePaths=/var/lib/monitoria-cloud-volumes
RestrictAddressFamilies=AF_INET AF_UNIX AF_NETLINK
CapabilityBoundingSet=
AmbientCapabilities=
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
StandardOutput=journal
StandardError=journal
LimitCORE=0
MemoryMax=512M
CPUQuota=50%
TasksMax=64
Restart=on-failure
RestartSec=15
"""


def fragments(profile):
    """Snippets for review in existing default-deny chains, never an nft transaction."""
    row, wan = profile["installation"], profile["wanInterface"]
    slot, port = row["networkSlot"], row["sources"][0]["ingressPort"]
    dev, ip = f"mch{slot}", f"10.254.{slot}.2"
    dest = ", ".join(sorted({a for b in row["backend"] for a in b["addresses"]}))
    return {
        "input": [f'iifname "{dev}" drop'],
        "prerouting": [f'iifname "{wan}" fib daddr type local tcp dport {port} dnat to {ip}:{port}'],
        "forward": [
            f'iifname "{wan}" oifname "{dev}" ip daddr {ip} ct state established,related accept',
            f'iifname "{wan}" oifname "{dev}" ct status dnat ip daddr {ip} tcp dport {port} ct state new limit rate 30/minute burst 8 packets accept',
            f'iifname "{dev}" oifname "{wan}" ip saddr {ip} ct state established,related accept',
            f'iifname "{dev}" oifname "{wan}" ip saddr {ip} ip daddr {{ {dest} }} tcp dport 443 ct state new accept',
            f'iifname "{dev}" drop', f'oifname "{dev}" drop'],
        "postrouting": [f'oifname "{wan}" ip saddr {ip} masquerade'],
    }


def canonical(value):
    return json.dumps(value, sort_keys=True, indent=2) + "\n"


def templates(profile):
    validate(profile)
    row = profile["installation"]
    spec = _layout(row)
    name = row["installationId"]
    state = DATA / name
    config = f"/etc/monitoria-cloud/{name}"
    prep = f"/usr/local/lib/monitoria-cloud/net-{name}.sh"
    unit = SYSTEM + f"monitoria-cloud-network-{name}.service"
    archive = f"monitoria-lite-archive-{name}.service"
    target = SYSTEM + f"monitoria-cloud-{name}.target"
    agent = SYSTEM + f"monitoria-cloud-agent-{name}.service"
    source = cloud._templates(spec)
    # Strict allowlist omits global inventory, firewall, sysctls and host-wide units.
    files = {k: source[k] for k in (SYSTEM + cloud.mount_unit(name), SYSTEM + cloud.media_unit(row),
             prep, unit, agent, target, config + "/hosts", config + "/namespace.nft", config + "/resolv.conf")}
    files[str(PRIVATE / name / "profile.json")] = (canonical(profile), 0o600)
    files[str(PRIVATE / name / "network-review.json")] = (canonical(fragments(profile)), 0o600)
    files[unit] = (files[unit][0].replace("monitoria-cloud-firewall.service ", "").replace(
        "ExecStart=", f"ExecStartPre=/usr/bin/python3 -IB {TOOLS}/inference.py admit {name}\nExecStart="), 0o644)
    user = cloud.linux_user(name)
    files[prep] = (files[prep][0] + f"install -d -o {user} -g {user} -m 0700 {state}/archive {state}/state/clip-buffer\n", 0o700)
    files[SYSTEM + archive] = (archive_unit(profile), 0o644)
    files[target] = (files[target][0].replace("Requires=", f"Requires={archive} ").replace(
        "After=", f"After={archive} "), 0o644)
    legacy = f"ExecStart={cloud.agent_executable(spec['installations'][0])} service\n"
    body = files[agent][0]
    if body.count(legacy) != 1 or body.count("ExecStart=") != 1:
        raise ValueError
    launch = (f"UnsetEnvironment=NODE_OPTIONS NODE_PATH\nExecStartPre={NODE} {AGENT} self-test\n"
              f"ExecStart={NODE} {AGENT} service\n")
    files[agent] = (body.replace(legacy, launch).replace("InaccessiblePaths=", f"InaccessiblePaths=-{state}/archive "), 0o644)
    return files


def render(profile, out):
    files = templates(profile)
    out.mkdir(mode=0o700, exist_ok=False)
    for path, (body, mode) in files.items():
        cloud.atomic(out / path.lstrip("/"), body, mode)


def archive_matches(profile, gateway_id, lease):
    row = profile["installation"]
    pair = cloud.lite_pair(row["liteVisit"])
    r2 = lease.get("r2")
    if (not isinstance(r2, dict) or
            any(not isinstance(r2.get(k), str) or not re.fullmatch(r"[!-~]{16,256}", r2[k])
                for k in ("accessKeyId", "secretAccessKey"))):
        return False
    now = time.time_ns() // 1000000
    return (profile["liteInstallationId"] == gateway_id == lease["installationId"]
            and row["installationId"] == lease["namespaceId"]
            and row["organizationId"] == lease["organizationId"]
            and profile["siteId"] == lease["siteId"] and profile["agentId"] == lease["agentId"]
            and lease["cameras"] == {"CAIXA": pair[0], "GERAL": pair[1]}
            and lease["kbps"] == row["liteVisit"]["kbps"]
            and profile["r2Host"] == lease["r2"]["accountId"] + ".r2.cloudflarestorage.com"
            and profile["r2Bucket"] == lease["r2"]["bucket"]
            and lease["enabled"] is True and type(lease["fromMs"]) is int and type(lease["untilMs"]) is int
            and 0 < lease["fromMs"] <= now < lease["untilMs"] <= now + 30*86400000)


def read_archive(path):
    import gateway
    with p.regular(path, True) as handle:
        entry = os.fstat(handle.fileno())
        raw = handle.read(8193)
    if entry.st_nlink != 1 or not 0 < len(raw) <= 8192:
        raise ValueError
    return json.loads(raw.decode("utf-8"), object_pairs_hook=gateway.unique)


def load_profile(name):
    if os.geteuid() or not re.fullmatch(p.UID, name):
        raise ValueError
    profile = p.metadata(PRIVATE / name / "profile.json", True)
    validate(profile)
    row = profile["installation"]
    if row["installationId"] != name:
        raise ValueError
    import gateway
    cfg = gateway.load_config(Path("/etc/monitoria-lite") / name, name)
    if (len(cfg["channels"]) != 2 or cfg["port"] != row["sources"][0]["ingressPort"]
            or cfg["bind"] != f"10.254.{row['networkSlot']}.2"):
        raise ValueError
    gateway.check_pair(cfg, ",".join(cloud.lite_pair(row["liteVisit"])))
    lease = read_archive(Path("/etc/monitoria-lite") / name / "archive.json")
    if not archive_matches(profile, cfg["installationId"], lease):
        raise ValueError
    return profile, cfg


def reviewed(profile):
    row = profile["installation"]
    name = row["installationId"]
    # Never generated by render. Requires explicit, out-of-band operator review.
    review = p.metadata(PRIVATE / name / "approval.json", True)
    flags = ["networkIsolated", "r2Restored30h", "spoolRecoveryTested",
             "peakApproved", "pairAuthorized", "clockVerified", "journalContinuityVerified"]
    cloud.strict(review, ["host", "profileSha256", "otherGrowthGiB", "archiveSha256", "nodeSha256", *flags])
    if (not all(review[k] is True for k in flags) or review["host"] != socket.gethostname()
            or review["host"] == p.HOST
            or review["profileSha256"] != hashlib.sha256(canonical(profile).encode()).hexdigest()
            or type(review["otherGrowthGiB"]) is not int or review["otherGrowthGiB"] < 0):
        raise ValueError
    if not agent_ok(row["agentRuntime"]) or not node_ok(review["nodeSha256"]):
        raise ValueError
    trusted_path(Path(TOOLS) / "archive.mjs")
    with p.regular(Path(TOOLS) / "archive.mjs") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != review["archiveSha256"]:
            raise ValueError
    return review["otherGrowthGiB"] * GIB


def admit(name):
    """ExecStartPre runs after mounting, before creating the new namespace."""
    profile, _ = load_profile(name)
    row = profile["installation"]
    extra = reviewed(profile)
    slot = row["networkSlot"]
    if (not os.path.samefile("/proc/self/ns/net", "/proc/1/ns/net") or
            not p.absent(Path("/run/netns") / ("mc-" + name)) or
            any(not p.absent(Path("/sys/class/net") / (i + str(slot))) for i in ("mch", "mcn")) or
            not (Path("/sys/class/net") / profile["wanInterface"]).is_dir() or
            not p.free_port(row["sources"][0]["ingressPort"]) or
            not forwarding() or not p.media_artifacts()):
        raise ValueError
    state = DATA / name
    volume = p.VOLUMES / (name + ".img")
    device = p.command("findmnt", "-n", "-o", "SOURCE", "--mountpoint", str(state))
    if not device or not re.fullmatch(r"/dev/loop[0-9]+", device):
        raise ValueError
    backing = Path("/sys/block") / Path(device).name / "loop/backing_file"
    image = volume.lstat()
    if (backing.read_text().rstrip("\n") != str(volume) or not stat.S_ISREG(image.st_mode)
            or image.st_uid != 0 or image.st_nlink != 1 or image.st_mode & 0o077
            or image.st_size != row["storageGiB"] * GIB or state.is_symlink()
            or p.disk(state)[1] < p.CLOSURE_FLOOR):
        raise ValueError
    stolen = steal()
    _, holes = image_growth()
    # The image is now present. Its allocated bytes are already accounted for
    # by statvfs and remaining holes by image_growth, so don't charge it twice.
    reserved = row["storageGiB"] * GIB
    report = forecast(row["liteVisit"]["kbps"], host_free() + reserved, holes, extra,
                      p.memory(), p.cpu_capacity(), os.getloadavg(), stolen, row["storageGiB"])
    if not all(report["checks"].values()):
        raise ValueError


def main(argv):
    cmd, *args = argv
    if cmd == "check":
        report = check(args)
        print(json.dumps(report, sort_keys=True, allow_nan=False, indent=2))
        return {"manual_review": 0, "incomplete": 2, "blocked": 3}[report["result"]]
    if cmd == "render":
        parser = p.Parser(allow_abbrev=False)
        parser.add_argument("--profile", type=Path, required=True)
        parser.add_argument("--out", type=Path, required=True)
        opts = parser.parse_args(args)
        with opts.profile.open("rb", opener=lambda n, f: os.open(n, f | os.O_NOFOLLOW | os.O_NONBLOCK)) as fp:
            info = os.fstat(fp.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_size > p.MIB or info.st_mode & 0o077
                    or info.st_uid != os.geteuid()):
                raise ValueError
            import gateway
            profile = json.loads(fp.read(p.MIB + 1), object_pairs_hook=gateway.unique)
        render(profile, opts.out)
        print("Perfil gerado para revisão. Nenhuma instalação ou ativação.")
        return 0
    if cmd == "admit":
        admit(*args)
        return 0
    if cmd == "bind":
        name, channel, mode = args
        profile, cfg = load_profile(name)
        reviewed(profile)
        import bind_camera
        bind_camera.bind_verified(name, channel, mode, cfg, profile["installation"], runtime_check=agent_ok)
        return 0
    raise ValueError


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception:
        sys.exit("Operação recusada. Confira perfil, recursos, isolamento e autorização.")

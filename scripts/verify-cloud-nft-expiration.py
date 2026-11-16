#!/usr/bin/env python3
"""Exercise real generated nft policy on three disposable network namespaces.

Router/publisher/receiver namespaces are fully detached from the runner's
firewall and network. The active established TCP connection must stop passing
publisher data after the nft timeout, independently of MediaMTX expireAt.
No VPS, external IP, credential or existing firewall is touched.
"""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import textwrap
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "infra/cloud-assisted"))
import cloudctl

def command(argv, *, capture=False, timeout=10, check=True):
    return subprocess.run(argv, check=check, timeout=timeout,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
        stderr=subprocess.PIPE if capture else subprocess.DEVNULL, text=True)

def ns(namespace, argv, **kwargs):
    return command(["ip", "netns", "exec", namespace, *argv], **kwargs)

def install_env(router, pub, recv):
    for item in (router, pub, recv):
        command(["ip", "netns", "add", item])
        ns(item, ["ip", "link", "set", "lo", "up"])
    # No host interface: both veth pairs live strictly inside namespaces.
    command(["ip", "link", "add", "twp0", "type", "veth", "peer", "name", "twr0"])
    command(["ip", "link", "set", "twp0", "netns", pub])
    command(["ip", "link", "set", "twr0", "netns", router])
    command(["ip", "link", "add", "mcn1", "type", "veth", "peer", "name", "mch1"])
    command(["ip", "link", "set", "mcn1", "netns", recv])
    command(["ip", "link", "set", "mch1", "netns", router])
    for item, interface, address in (
        (pub, "twp0", "11.12.13.14/29"),
        (router, "twr0", "11.12.13.13/29"),
        (recv, "mcn1", "10.254.1.2/30"),
        (router, "mch1", "10.254.1.1/30"),
    ):
        ns(item, ["ip", "address", "add", address, "dev", interface])
        ns(item, ["ip", "link", "set", interface, "up"])
    ns(pub, ["ip", "address", "add", "11.12.13.10/29", "dev", "twp0"])
    ns(pub, ["ip", "route", "add", "10.254.1.0/30", "via", "11.12.13.13"])
    ns(recv, ["ip", "route", "add", "11.12.13.8/29", "via", "10.254.1.1"])
    ns(router, ["sysctl", "-q", "-w", "net.ipv4.ip_forward=1"])

def spec():
    return {
        "sshCidr": "8.8.8.8/32",
        "installations": [{
            "installationId": "00000000-0000-4000-8000-000000000001",
            "organizationId": "00000000-0000-4000-8000-000000000011",
            "networkSlot": 1, "storageGiB": 4,
            "backend": [{"host": "monitoria.cam", "addresses": ["1.1.1.1"]}],
            "sources": [{"sourceId": "00000000-0000-4000-8000-000000000021",
                         "protocol": "rtmp_push_remote", "address": "pending", "port": 20001}],
        }],
    }

SERVER = r'''
import socket,threading
s=socket.socket()
s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
s.bind(("10.254.1.2",1935))
s.listen(8)
def echo(c):
  c.settimeout(12)
  try:
    while True:
      try: data=c.recv(128)
      except socket.timeout: break
      if not data: break
      c.sendall(data)
  except (BrokenPipeError,ConnectionResetError):
    pass
  finally:
    c.close()
while True:
  c,_=s.accept()
  threading.Thread(target=echo,args=(c,),daemon=True).start()
'''

CLIENT = r'''
import socket,sys,time
mode=sys.argv[1]
src="11.12.13.10" if mode=="wrong-source" else "11.12.13.14"
sock=socket.socket()
sock.bind((src,0))
sock.settimeout(1.3)
if mode=="closed" or mode=="wrong-source":
  try:
    sock.connect(("10.254.1.2",1935))
  except (socket.timeout, ConnectionRefusedError, OSError):
    sys.exit(0)
  raise SystemExit("unapproved_origin_reached_server")
for _ in range(10):
  try:
    sock.connect(("10.254.1.2",1935))
    break
  except (socket.timeout,OSError):
    time.sleep(.15)
else:
  raise SystemExit("authorized_origin_cannot_connect")
sock.sendall(b"before")
if sock.recv(128)!=b"before":
  raise SystemExit("no_original_echo")
if mode=="temporary":
  time.sleep(4.2)
  sock.sendall(b"after")
  try:
    data=sock.recv(128)
  except socket.timeout:
    data=b""
  if data==b"after":
    raise SystemExit("expired_established_connection_still_forwarded")
sock.close()
'''

def run():
    if os.geteuid():
        raise RuntimeError("isolated_root_required")
    code = secrets.token_hex(2)
    router, pub, recv = ("mnr"+code, "mnp"+code, "mns"+code)
    names = (router,pub,recv)
    server = None
    try:
        install_env(router,pub,recv)
        with tempfile.TemporaryDirectory(prefix="cloud-nft-ttl-") as tmp:
            cloudctl.render(spec(), tmp)
            nft_path = (Path(tmp)/"etc/monitoria-cloud/network.nft")
            ns(router, ["nft", "-f", str(nft_path)])
            server=subprocess.Popen(
                ["ip", "netns", "exec", recv, sys.executable, "-u", "-c", SERVER],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(.35)
            ns(pub, [sys.executable, "-c", CLIENT, "closed"], timeout=8)
            ns(router, ["nft", "add", "element", "inet", "monitoria_cloud",
                "remote_enroll", "{ 10.254.1.2 . 1935 timeout 3s }"])
            # A pre-existing TCP session must stop receiving publisher data
            # once the *kernel* times out the enrollment element.
            ns(pub, [sys.executable, "-c", CLIENT, "temporary"], timeout=15)
            # A pinned origin may reconnect, but another source remains blocked.
            ns(router, ["nft", "add", "element", "inet", "monitoria_cloud",
                "remote_pinned", "{ 11.12.13.14 . 10.254.1.2 . 1935 }"])
            ns(pub, [sys.executable, "-c", CLIENT, "pinned"], timeout=12)
            ns(pub, [sys.executable, "-c", CLIENT, "wrong-source"], timeout=8)
    finally:
        if server:
            server.terminate()
            try: server.wait(timeout=3)
            except subprocess.TimeoutExpired:server.kill();server.wait()
        for name in names:
            command(["ip","netns","del",name],check=False)
    print("PASS: real nft 3s timeout drops established RTMP TCP, authorized pin reconnects, other origin denied. All networks isolated.")

if __name__=="__main__":
    try:
        run()
    except Exception as exc:
        print("FAIL: isolated nft expiration / reverse-NAT proof:",
              type(exc).__name__, file=sys.stderr)
        sys.exit(1)

"""MonitorIA Android Lite. One isolated installation per Linux process."""

import asyncio
import contextlib
import hashlib
import hmac
import http.client
import ipaddress
import json
import logging
import os
import re
import socket
import ssl
import stat
import struct
import sys
from pathlib import Path

from relay_rtsp import HEADER_LIMIT, MAX_READERS, Stream

UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
HELLO = re.compile(rb"ML1 (" + UUID.encode() + rb") ([A-Za-z0-9_-]{43}) ([1-8])\n")
LO_ALIAS = "10.253.0.1"
RECHECK = 60
RETRY = 15
LEASE = 120
HTTP_TIMEOUT = 5
LOG = logging.getLogger("lite")
CONNECTION_ERRORS = (OSError, EOFError, ValueError, asyncio.LimitOverrunError)


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def check_file(handle):
    info = os.fstat(handle.fileno())
    if (not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or
            info.st_uid not in {0, os.geteuid()} or info.st_nlink != 1):
        raise ValueError


def private(path):
    return open(path, 'rb', opener=lambda name, flags: os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK))


def check_port(port):
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError


def load_config(folder, expected_id):
    with private(folder / "gateway.json") as handle:
        check_file(handle)
        cfg = json.loads(handle.read(16385), object_pairs_hook=unique)
        if handle.tell() > 16384:
            raise ValueError
    if (set(cfg) != {"namespaceId", "installationId", "tokenSha256", "bind", "port", "channels"}
            or cfg["namespaceId"] != expected_id or not re.fullmatch(UUID, expected_id)
            or not re.fullmatch(UUID, cfg["installationId"])
            or not re.fullmatch("[a-f0-9]{64}", cfg["tokenSha256"])
            or not isinstance(cfg["channels"], dict) or not 1 <= len(cfg["channels"]) <= 4):
        raise ValueError
    bind = ipaddress.IPv4Address(cfg["bind"])
    if (str(bind) != cfg["bind"] or bind not in ipaddress.IPv4Network("10.254.0.0/16")
            or bind.packed[-1] != 2 or not 1 <= bind.packed[-2] <= 200):
        raise ValueError
    check_port(cfg["port"])
    if not 21000 <= cfg["port"] <= 21999:
        raise ValueError
    ports = {cfg["port"]}
    cameras = set()
    for channel, spec in cfg["channels"].items():
        if (not re.fullmatch("[1-8]", channel) or set(spec) != {"port", "cameraId"}
                or not re.fullmatch(UUID, spec["cameraId"]) or spec["cameraId"] in cameras
                or spec["port"] in ports):
            raise ValueError
        check_port(spec["port"])
        ports.add(spec["port"])
        cameras.add(spec["cameraId"])
    return cfg


def tls_context(folder):
    with private(folder / "privkey.pem") as key:
        check_file(key)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(folder / "fullchain.pem", folder / "privkey.pem", password=b"")
    return context


def remote_auth(identity, token, channel, camera_id):
    # Fixed TLS origin and path. http.client never follows a redirect.
    client = http.client.HTTPSConnection("monitoria.cam", timeout=HTTP_TIMEOUT,
                                         context=ssl.create_default_context())
    try:
        body = json.dumps({"kind": "gateway", "channel": int(channel), "cameraId": camera_id})
        client.request("POST", "/api/agent/lite", body, {
            "Authorization": f"Bearer {identity}.{token}", "Content-Type": "application/json",
            "Cache-Control": "no-store",
        })
        result = client.getresponse()
        if result.status in (408, 429) or result.status >= 500:
            return None
        if result.status != 200:
            return False
        data = result.read(HEADER_LIMIT + 1)
        if len(data) > HEADER_LIMIT:
            return False
        payload = json.loads(data, object_pairs_hook=unique)
        channels = payload.get("channels")
        return (payload.get("enabled") is True and isinstance(channels, list) and len(channels) == 1
                and isinstance(channels[0], dict) and type(channels[0].get("channel")) is int
                and channels[0]["channel"] == int(channel) and type(channels[0].get("stream")) is int
                and channels[0]["stream"] in (1, 2))
    except (OSError, http.client.HTTPException):
        return None
    except (ValueError, AttributeError, RecursionError):
        return False
    finally:
        client.close()


async def verify(*args):
    try:
        return await asyncio.wait_for(asyncio.to_thread(remote_auth, *args), HTTP_TIMEOUT + 1)
    except TimeoutError:
        return None


def loopback_socket(host, port):
    # The Linux Agent requires RFC1918 in manualRtspUrl. The /32 alias lives
    # only on lo in this installation's network namespace. Bind to lo as well.
    if host not in (LO_ALIAS, "127.0.0.1"):
        raise ValueError
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, b"lo\x00")
        sock.bind((host, port))
        return sock
    except BaseException:
        sock.close()
        raise


async def close(writer):
    writer.close()
    try:
        await asyncio.wait_for(writer.wait_closed(), 1)
    except (OSError, TimeoutError):
        writer.transport.abort()


class Gateway:
    def __init__(self, cfg, authorize=verify, host=LO_ALIAS):
        self.cfg = cfg
        self.authorize = authorize
        self.host = host
        self.publishers = set()
        self.streams = {}
        self.readers = {k: 0 for k in cfg["channels"]}
        self.pending = 0

    async def serve(self, context):
        async with contextlib.AsyncExitStack() as stack:
            for channel, spec in self.cfg["channels"].items():
                sock = loopback_socket(self.host, spec["port"])
                server = await asyncio.start_server(
                    lambda r, w, ch=channel: self.watch(ch, r, w), sock=sock, limit=HEADER_LIMIT)
                await stack.enter_async_context(server)
            ingress = await asyncio.start_server(
                self.accept, host=self.cfg["bind"], port=self.cfg["port"],
                ssl=context, limit=16384, ssl_handshake_timeout=5,
                ssl_shutdown_timeout=1, backlog=32)
            await stack.enter_async_context(ingress)
            LOG.info("Receptor iniciado")
            await ingress.serve_forever()

    async def watch(self, channel, reader, writer):
        stream = self.streams.get(channel)
        if stream is None or not stream.started or self.readers[channel] >= MAX_READERS:
            writer.write(b"RTSP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n")
            return await close(writer)
        self.readers[channel] += 1
        stream.clients.add(writer)
        try:
            await stream.play(reader, writer)
        except CONNECTION_ERRORS:
            pass
        except Exception:
            LOG.error("Falha interna do leitor local")
        finally:
            self.readers[channel] -= 1
            stream.clients.discard(writer)
            stream.viewers.discard(writer)
            await close(writer)

    async def renew(self, args, last_ok):
        clock = asyncio.get_running_loop().time
        delay = RECHECK
        while True:
            async with asyncio.timeout_at(last_ok + LEASE):
                await asyncio.sleep(delay)
                allowed = await self.authorize(*args)
                if allowed is False:
                    LOG.warning("Autorização revogada")
                    return
                if allowed is True:
                    last_ok = clock()
                    delay = RECHECK
                else:
                    delay = RETRY

    async def publish(self, reader, writer, token, channel):
        spec = self.cfg["channels"][channel]
        args = (self.cfg["installationId"], token, channel, spec["cameraId"])
        allowed = await self.authorize(*args)
        if allowed is not True:
            if allowed is False:
                writer.write(b"DENY\n")
            return
        last_ok = asyncio.get_running_loop().time()
        writer.write(b"OK\n")
        async with asyncio.timeout(15):
            length, = struct.unpack("!I", await reader.readexactly(4))
            if not 1 <= length <= HEADER_LIMIT:
                raise ValueError
            stream = Stream(await reader.readexactly(length), f"rtsp://{self.host}:{spec['port']}/stream0")
        self.streams[channel] = stream
        tasks = [asyncio.create_task(stream.feed(reader)), asyncio.create_task(self.renew(args, last_ok))]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            self.streams.pop(channel, None)
            stream.disconnect()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            LOG.info("Fluxo encerrado no canal %s, %d pacotes RTP", channel, stream.packets)

    async def accept(self, reader, writer):
        if self.pending >= 24:
            return await close(writer)
        self.pending += 1
        try:
            # Fixed-length, canonical preamble. No data from the reader is ever
            # used to select a host/port or forwarded as an upstream command.
            raw = await asyncio.wait_for(reader.readuntil(b"\n"), 5)
            match = HELLO.fullmatch(raw)
            if not match:
                writer.write(b"DENY\n")
                return
            identity, token, channel = (v.decode("ascii") for v in match.groups())
            digest = hashlib.sha256(match[2]).hexdigest()
            if (identity != self.cfg["installationId"] or channel not in self.cfg["channels"]
                    or not hmac.compare_digest(digest, self.cfg["tokenSha256"])):
                writer.write(b"DENY\n")
                return
            if channel in self.publishers:
                return
            self.publishers.add(channel)
            try:
                await self.publish(reader, writer, token, channel)
            finally:
                self.publishers.discard(channel)
        except CONNECTION_ERRORS:
            pass
        except Exception:
            LOG.error("Falha interna do receptor")
        finally:
            self.pending -= 1
            await close(writer)


def check_pair(cfg, pair):
    # A newly issued key or a configuration reload must still cover the exact pair.
    ids = pair.split(',')
    actual = {ch["cameraId"] for ch in cfg["channels"].values()}
    if len(ids) != 2 or len(set(ids)) != 2 or not set(ids) <= actual:
        raise ValueError


async def main():
    folder = Path(os.environ["CREDENTIALS_DIRECTORY"])
    cfg = load_config(folder, sys.argv[1])
    context = tls_context(folder)
    if len(sys.argv) > 2:
        if len(sys.argv) not in (5, 6) or sys.argv[2:5] != ["--check", cfg["bind"], str(cfg["port"])]:
            raise ValueError
        if len(sys.argv) == 6:
            check_pair(cfg, sys.argv[5])
        return
    await Gateway(cfg).serve(context)


if __name__ == "__main__":
    logging.basicConfig(format="%(levelname)s %(message)s", level=logging.INFO)
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
    except Exception:
        sys.exit("Receptor indisponível. Verifique a configuração, certificados, portas e isolamento.")

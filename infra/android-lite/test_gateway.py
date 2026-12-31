"""Run with python3 -B -m unittest -v. Only synthetic media over loopback."""

import asyncio
import contextlib
import copy
import hashlib
import json
import os
import secrets
import shutil
import socket
import ssl
import struct
import subprocess
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, patch

import gateway
import relay_rtsp

LOCAL = "127.0.0.1"


def sdp(codec="H264", params=""):
    options = [f"a=fmtp:96 {params}"] if params else []
    return "\r\n".join(["v=0", "o=- 0 0 IN IP4 127.0.0.1", "s=MonitorIA", "c=IN IP4 0.0.0.0",
                         "t=0 0", "a=control:*", "m=video 0 RTP/AVP 96",
                         f"a=rtpmap:96 {codec}/90000", *options, "a=control:trackID=0", ""]).encode()


def sample():
    return {"namespaceId": str(uuid.uuid4()), "installationId": str(uuid.uuid4()), "bind": "10.254.23.2", "port": 21023,
            "tokenSha256": hashlib.sha256(os.urandom(32)).hexdigest(),
            "channels": {"1": {"cameraId": str(uuid.uuid4()), "port": 8554},
                         "5": {"cameraId": str(uuid.uuid4()), "port": 8555}}}


def packet(data, index=0):
    return struct.pack("!BBH", 36, index, len(data)) + data


def video(n):
    return packet(struct.pack("!BBHII", 128, 96, n, n * 9000, 123) + b"video")


def frame(data):
    return struct.pack("!I", len(data)) + data


class Contract(unittest.TestCase):
    def test_private_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            path = folder / "gateway.json"
            cfg = sample()
            identity = cfg["namespaceId"]
            path.write_text(json.dumps(cfg))
            path.chmod(0o644)
            with self.assertRaises(ValueError):
                gateway.load_config(folder, identity)
            path.chmod(0o600)
            self.assertEqual(gateway.load_config(folder, identity), cfg)
            with self.assertRaises(ValueError):
                gateway.load_config(folder, str(uuid.uuid4()))
            for key, change in [("bind", "0.0.0.0"), ("bind", "10.253.0.1"), ("port", 8554),
                                ("channels", {}), ("tokenSha256", "no"), ("extra", False)]:
                path.write_text(json.dumps({**cfg, key: change}))
                with self.assertRaises(ValueError):
                    gateway.load_config(folder, identity)
            for key in ["port", "cameraId"]:
                bad = copy.deepcopy(cfg)
                bad["channels"]["5"][key] = cfg["channels"]["1"][key]
                path.write_text(json.dumps(bad))
                with self.assertRaises(ValueError):
                    gateway.load_config(folder, identity)
            path.write_text('{"port":21023,' + json.dumps(cfg)[1:])
            with self.assertRaises(ValueError):
                gateway.load_config(folder, identity)
            path.rename(folder / "real")
            path.symlink_to(folder / "real")
            with self.assertRaises(OSError):
                gateway.load_config(folder, identity)
            with self.assertRaises(ValueError):
                gateway.loopback_socket("0.0.0.0", 8554)

    def test_sdp_and_rtp(self):
        h264 = sdp(params="packetization-mode=1; profile-level-id=42C01E; sprop-parameter-sets=YQ==,Yg==")
        h265 = sdp("H265", "profile-id=1;sprop-vps=QQ==;sprop-sps=Qg==;sprop-pps=Qw==")
        for data in (h264, h265, sdp()):
            self.assertEqual(relay_rtsp.parse_sdp(data), (96, data))
        for data in [sdp("VP9"), sdp(params="packetization-mode=1;url=http://example.com"),
                     sdp().replace(b"trackID=0", b"rtsp://example.com"), sdp() + b"m=audio 0 RTP/AVP 0\r\n",
                     sdp().replace(b"rtpmap:96", b"rtpmap:95"), sdp().replace(b"127.0.0.1", b"192.168.0.1")]:
            with self.assertRaises(ValueError):
                relay_rtsp.parse_sdp(data)
        for data in [b"x", b"\x80\x60" + bytes(10), b"\x90\x60" + bytes(12),
                     b"\x80\x61" + bytes(20), b"\x80\x61" + bytes(11)]:
            with self.assertRaises(ValueError):
                relay_rtsp.validate_packet(0, data, 96)

    @patch("gateway.http.client.HTTPSConnection")
    def test_backend_authority(self, https):
        cfg = sample()
        token = secrets.token_urlsafe(32)
        camera = cfg["channels"]["1"]["cameraId"]
        response = https.return_value.getresponse.return_value
        for status, data, expected in [(200, {"enabled": True, "channels": [{"channel": 1, "stream": 2}]}, True),
                                       (200, {"enabled": True, "channels": [{"channel": 5}]}, False),
                                       (200, {"enabled": False, "channels": [{"channel": 1}]}, False),
                                       (403, {}, False), (302, {}, False), (500, {}, None), (429, {}, None)]:
            response.status = status
            response.read.return_value = json.dumps(data).encode()
            self.assertIs(gateway.remote_auth(cfg["installationId"], token, "1", camera), expected)
        method, path, body, headers = https.return_value.request.call_args.args
        self.assertEqual((method, path), ("POST", "/api/agent/lite"))
        self.assertEqual(json.loads(body), {"kind": "gateway", "channel": 1, "cameraId": camera})
        self.assertEqual(headers["Authorization"], "Bearer " + cfg["installationId"] + "." + token)


class Relay(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        folder = Path(cls.tmp.name)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-keyout", str(folder / "privkey.pem"), "-out", str(folder / "fullchain.pem"),
                        "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,DNS:probe.monitoria.cam"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        cls.tls = gateway.tls_context(folder)
        cls.client = ssl.create_default_context(cafile=str(folder / "fullchain.pem"))

    async def asyncSetUp(self):
        self.cfg = sample()
        self.token = secrets.token_urlsafe(32)
        self.cfg["tokenSha256"] = hashlib.sha256(self.token.encode()).hexdigest()
        self.auth = AsyncMock(return_value=True)
        self.gateway = gateway.Gateway(self.cfg, self.auth, host=LOCAL)
        self.hello = f"ML1 {self.cfg['installationId']} {self.token} 1\n".encode()
        for ch, spec in self.cfg["channels"].items():
            sock = gateway.loopback_socket(LOCAL, 0)
            spec["port"] = sock.getsockname()[1]
            server = await asyncio.start_server(lambda r, w, c=ch: self.gateway.watch(c, r, w), sock=sock)
            await self.enterAsyncContext(server)
        self.port = self.cfg["channels"]["1"]["port"]
        self.url = f"rtsp://{LOCAL}:{self.port}/stream0"
        ingress = await asyncio.start_server(self.gateway.accept, LOCAL, 0, ssl=self.tls)
        await self.enterAsyncContext(ingress)
        self.tls_port = ingress.sockets[0].getsockname()[1]

    async def connect(self, hello=None, expected=b"OK\n"):
        r, w = await asyncio.open_connection(LOCAL, self.tls_port, ssl=self.client, server_hostname="localhost")
        self.addAsyncCleanup(gateway.close, w)
        w.write(hello or self.hello)
        self.assertEqual(await asyncio.wait_for(r.readline(), 2), expected)
        return r, w

    async def viewer(self, channel="1"):
        r, w = await asyncio.open_connection(LOCAL, self.cfg["channels"][channel]["port"])
        self.addAsyncCleanup(gateway.close, w)
        return r, w

    async def ready(self):
        async with asyncio.timeout(1):
            while not (self.gateway.streams.get("1") and self.gateway.streams["1"].started):
                await asyncio.sleep(.005)

    async def test_reject_before_stream(self):
        for bad in [b"ML1 bad\n", self.hello.replace(self.token.encode(), secrets.token_urlsafe(32).encode()),
                    self.hello[:-2] + b"2\n", self.hello.replace(b"ML1", b"ML2"),
                    self.hello.replace(self.cfg["installationId"].encode(), str(uuid.uuid4()).encode())]:
            await self.connect(bad, b"DENY\n")
        self.auth.assert_not_awaited()
        self.auth.return_value = False
        await self.connect(expected=b"DENY\n")
        self.auth.return_value = None
        await self.connect(expected=b"")
        self.assertFalse(self.gateway.streams)

    async def test_ignored_stale_credentials_and_bad_media(self):
        for bad in [struct.pack("!I", 8193), frame(sdp("INVALID")), frame(sdp()) + packet(b"bad"),
                    frame(sdp()) + packet(b"\x80\x60" + bytes(40), 2)]:
            r, w = await self.connect()
            w.write(bad)
            self.assertEqual(await asyncio.wait_for(r.read(), 1), b"")
        r, w = await self.connect()
        w.write(frame(sdp()) + video(1) + video(2))
        await self.ready()
        await self.connect(expected=b"")
        self.assertTrue(self.gateway.streams["1"].started)
        reader, _ = await self.viewer("5")
        self.assertIn(b"503", await reader.readline())

    async def test_session_and_recovery(self):
        source, producer = await self.connect()
        producer.write(frame(sdp()) + video(1) + video(2))
        await self.ready()
        reader, viewer = await self.viewer()

        async def command(verb, extra="", track=""):
            viewer.write(f"{verb} {self.url}{track} RTSP/1.0\r\nCSeq: 1\r\n{extra}\r\n".encode())
            return await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 1)

        self.assertIn(b"200 OK", await command("DESCRIBE"))
        self.assertEqual(await reader.readexactly(len(sdp())), sdp())
        setup = await command("SETUP", "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n", "/trackID=0")
        session = setup.split(b"Session: ")[1].split(b";")[0].decode()
        self.assertIn(b"200 OK", await command("PLAY", f"Session: {session}\r\n"))
        producer.write(video(3))
        self.assertEqual(await asyncio.wait_for(reader.readexactly(len(video(3))), 1), video(3))
        viewer.write(packet(b"receiver report", 1))
        with self.assertRaises(TimeoutError):
            await asyncio.wait_for(source.read(1), .05)
        await gateway.close(producer)
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), b"")
        await self.connect()

    async def test_silence_or_same_timestamp(self):
        with patch("relay_rtsp.VIDEO_TIMEOUT", .07):
            r, w = await self.connect()
            w.write(frame(sdp()) + video(1) * 3 + packet(b"\x80\xc8\x00\x06" + bytes(24), 1))
            self.assertEqual(await asyncio.wait_for(r.read(), 1), b"")

    async def test_revocation_and_bounded_outage(self):
        with patch.multiple("gateway", RECHECK=.04, RETRY=.03, LEASE=.15):
            for verdict in [False, None]:
                self.auth.return_value = True
                r, w = await self.connect()
                self.auth.return_value = verdict
                w.write(frame(sdp()) + video(1) + video(2))
                await self.ready()
                self.assertEqual(await asyncio.wait_for(r.read(), 1), b"")
                self.assertFalse(self.gateway.streams)

    @unittest.skipUnless(shutil.which("java"), "JDK not installed")
    async def test_java_uplink_wire(self):
        directory = Path(__file__).resolve().parent
        java = directory.parents[1] / "android-lite/app/src/main/java/cam/monitoria/lite"
        folder = Path(self.tmp.name)
        (folder / "hosts").write_text("127.0.0.1 probe.monitoria.cam\n")
        build = await asyncio.create_subprocess_exec(
            "java", "-m", "jdk.compiler/com.sun.tools.javac.Main", "-source", "8", "-target", "8", "-Xlint:-options", "-d", str(folder),
            str(java / "RtspSource.java"), str(java / "Uplink.java"), str(directory / "UplinkProbe.java"))
        self.assertEqual(await build.wait(), 0)
        child = await asyncio.create_subprocess_exec(
            "java", f"-Djdk.net.hosts.file={folder}/hosts", "-cp", str(folder),
            "cam.monitoria.lite.UplinkProbe", str(folder / "fullchain.pem"), str(self.tls_port),
            stdin=subprocess.PIPE)
        try:
            for data in [f"{self.cfg['installationId']}.{self.token}".encode(), sdp()]:
                child.stdin.write(struct.pack("!H", len(data)) + data)
            for n in range(3):
                child.stdin.write(video(n)[4:17])
            async with asyncio.timeout(8):
                while not self.gateway.streams.get("1") or self.gateway.streams["1"].packets != 3:
                    self.assertIsNone(child.returncode)
                    await asyncio.sleep(.02)
            self.assertTrue(self.gateway.streams["1"].started)
            child.stdin.close()
            self.assertEqual(await asyncio.wait_for(child.wait(), 2), 0)
        finally:
            if child.returncode is None:
                child.kill()
                await child.wait()

    @unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg not installed")
    async def test_ffmpeg_h264_and_h265(self):
        for codec, encoder in [("H264", "libx264"), ("H265", "libx265")]:
            with self.subTest(codec):
                await self.roundtrip(codec, encoder)

    async def roundtrip(self, codec, encoder):
        r, producer = await self.connect()
        producer.write(frame(sdp(codec)))
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.bind((LOCAL, 0))
        sock.setblocking(False)
        self.addCleanup(sock.close)
        dst = f"rtp://{LOCAL}:{sock.getsockname()[1]}?pkt_size=1200"

        async def forward():
            while True:
                data = await asyncio.get_running_loop().sock_recv(sock, 65536)
                producer.write(packet(data))
                await producer.drain()

        async def ffmpeg(*args):
            return await asyncio.create_subprocess_exec(
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", *args,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        options = ["-x265-params", "pools=1:log-level=error"] if codec == "H265" else []
        send = await ffmpeg("-re", "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=10", "-t", "8",
                            "-c:v", encoder, "-g", "5", "-preset", "ultrafast", "-threads", "1",
                            "-tune", "zerolatency", *options, "-f", "rtp", "-payload_type", "96", dst)
        pump = asyncio.create_task(forward())
        receive = None
        try:
            await self.ready()
            source = self.url.replace("://", "://bridge@")
            receive = await ffmpeg("-rtsp_transport", "tcp", "-analyzeduration", "600000", "-probesize",
                                   "32768", "-i", source, "-frames:v", "1", "-f", "md5", "-")
            output, error = await asyncio.wait_for(receive.communicate(), 7)
            self.assertEqual(receive.returncode, 0, error)
            self.assertRegex(output, rb"MD5=[0-9a-f]{32}")
        finally:
            pump.cancel()
            await asyncio.gather(pump, return_exceptions=True)
            await gateway.close(producer)
            for process in [send, receive]:
                if process and process.returncode is None:
                    with contextlib.suppress(ProcessLookupError):
                        process.kill()
                    await process.communicate()

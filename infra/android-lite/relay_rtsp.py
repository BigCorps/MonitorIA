"""Minimal RTSP/TCP reader for a single in-memory RTP source. No upstream control."""

import asyncio
import re
import secrets
import struct

HEADER_LIMIT = 8192
MAX_READERS = 4
MAX_BACKLOG = 256 * 1024
VIDEO_TIMEOUT = 20
PLAY_IDLE = 90
METHODS = "OPTIONS, DESCRIBE, SETUP, PLAY, GET_PARAMETER, TEARDOWN"


def parse_sdp(data):
    # Accept exactly the Android video-only dialect. Never relay a DVR URL,
    # address, free-form metadata, second media line or new transport.
    lines = data.decode("ascii").replace("\r\n", "\n").removesuffix("\n").split("\n")
    prefix = ["v=0", "o=- 0 0 IN IP4 127.0.0.1", "s=MonitorIA", "c=IN IP4 0.0.0.0",
              "t=0 0", "a=control:*"]
    if len(lines) not in (9, 10) or lines[:6] != prefix or lines[-1] != "a=control:trackID=0":
        raise ValueError
    media = re.fullmatch(r"m=video 0 RTP/AVP (9[6-9]|1[01][0-9]|12[0-7])", lines[6])
    if not media:
        raise ValueError
    pt = media[1]
    if lines[7] not in (f"a=rtpmap:{pt} H264/90000", f"a=rtpmap:{pt} H265/90000"):
        raise ValueError
    if len(lines) == 10:
        pattern = (r"(?:packetization-mode=[01]|profile-level-id=[0-9A-Fa-f]{6}|"
                   r"(?:profile-id|tier-flag|level-id)=[0-9]{1,3}|interop-constraints=[0-9a-fA-F]{1,32}|"
                   r"sprop-(?:parameter-sets|sps|pps|vps)=[A-Za-z0-9+/=,]+)")
        if not re.fullmatch(f"a=fmtp:{pt} {pattern}(?:; *{pattern})*", lines[8]):
            raise ValueError
    return int(pt), ("\r\n".join(lines) + "\r\n").encode("ascii")


def validate_packet(index, data, pt):
    if len(data) < 8 or data[0] >> 6 != 2:
        raise ValueError
    if index == 1:
        # The Android source strips SDES. Accept only the sender report.
        if (data[1] != 200 or len(data) != 28 + 24 * (data[0] & 31)
                or len(data) != 4 * (1 + int.from_bytes(data[2:4], "big"))):
            raise ValueError
        return None
    if index != 0 or data[1] & 127 != pt:
        raise ValueError
    header = 12 + 4 * (data[0] & 15)
    if data[0] & 16:  # header extension
        if header + 4 > len(data):
            raise ValueError
        header += 4 + 4 * int.from_bytes(data[header + 2:header + 4], "big")
    if len(data) <= header + (data[-1] if data[0] & 32 else 0):
        raise ValueError
    return data[4:8]


async def read_request(reader):
    first = await reader.readexactly(1)
    if first == b"$":
        # Drain back-channel receiver reports without writing to the Android socket.
        index, size = struct.unpack("!BH", await reader.readexactly(3))
        if index != 1 or size > HEADER_LIMIT:
            raise ValueError
        await reader.readexactly(size)
        return None
    raw = first + await reader.readuntil(b"\r\n\r\n")
    lines = raw[:-4].decode("ascii").split("\r\n")
    method, uri, protocol = lines[0].split(" ")
    if protocol != "RTSP/1.0":
        raise ValueError
    headers = {}
    for line in lines[1:]:
        key, value = line.split(":", 1)
        if key.lower() in headers:
            raise ValueError
        headers[key.lower()] = value.strip()
    if (headers.get("content-length", "0") != "0" or
            not re.fullmatch("[0-9]{1,10}", headers.get("cseq", ""))):
        raise ValueError
    return method, uri, headers


class Stream:
    def __init__(self, sdp, base):
        self.pt, self.sdp = parse_sdp(sdp)
        self.base = base
        self.started = False
        self.clients = set()
        self.viewers = set()
        self.packets = 0

    async def feed(self, reader):
        clock = asyncio.get_running_loop().time
        deadline = clock() + VIDEO_TIMEOUT
        last = None
        batch = 0
        while True:
            if clock() > deadline:
                raise TimeoutError
            async with asyncio.timeout_at(deadline):
                header = await reader.readexactly(4)
                magic, index, size = struct.unpack("!BBH", header)
                if magic != 36 or index > 1:
                    raise ValueError
                data = await reader.readexactly(size)
            stamp = validate_packet(index, data, self.pt)
            if stamp is not None:
                if last is not None and stamp != last:
                    self.started = True
                    deadline = clock() + VIDEO_TIMEOUT
                last = stamp
                self.packets += 1
            packet = header + data
            for viewer in tuple(self.viewers):
                # A blocked reader must not throttle the DVR or other readers.
                if viewer.is_closing() or viewer.transport.get_write_buffer_size() > MAX_BACKLOG:
                    self.viewers.discard(viewer)
                    viewer.transport.abort()
                else:
                    viewer.write(packet)
            batch += 1
            if batch == 64:
                batch = 0
                await asyncio.sleep(0)

    def disconnect(self):
        self.started = False
        for client in self.clients:
            client.transport.abort()
        self.clients.clear()
        self.viewers.clear()

    async def play(self, reader, writer):
        session = None
        while self.started:
            request = await asyncio.wait_for(read_request(reader), PLAY_IDLE if session else 8)
            if request is None:
                continue
            method, uri, headers = request
            code = "200 OK"
            fields = []
            body = b""
            if uri not in (self.base, self.base + "/", self.base + "/trackID=0") and not (
                    method == "OPTIONS" and uri == "*"):
                code = "404 Not Found"
            elif method == "OPTIONS":
                fields.append("Public: " + METHODS)
            elif method == "DESCRIBE":
                fields.extend(["Content-Base: " + self.base + "/", "Content-Type: application/sdp"])
                body = self.sdp
            elif method == "SETUP":
                transport = headers.get("transport", "").lower().replace(" ", "")
                if session or uri != self.base + "/trackID=0" or not re.fullmatch(
                        r'rtp/avp/tcp;unicast;interleaved=0-1(?:;mode="?play"?)?', transport):
                    code = "461 Unsupported Transport"
                else:
                    session = secrets.token_hex(12)
                    fields.append("Transport: RTP/AVP/TCP;unicast;interleaved=0-1")
                    fields.append("Session: " + session + ";timeout=60")
            elif method not in ("PLAY", "GET_PARAMETER", "TEARDOWN"):
                code = "405 Method Not Allowed"
            elif not session or headers.get("session", "").split(";")[0] != session:
                code = "454 Session Not Found"
            else:
                fields.append("Session: " + session)
                if method == "PLAY":
                    fields.append("Range: npt=now-")
                    self.viewers.add(writer)
            response = [f"RTSP/1.0 {code}", "CSeq: " + headers["cseq"], *fields,
                        f"Content-Length: {len(body)}", "", ""]
            writer.write("\r\n".join(response).encode("ascii") + body)
            await asyncio.wait_for(writer.drain(), 5)
            if code != "200 OK" or method == "TEARDOWN":
                return

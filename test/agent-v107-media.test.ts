import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { validateStream } from "../agent/src/discovery/validate";
import { sanitizeFfmpegError } from "../agent/src/ffmpeg";
import { enableV106RuntimeVersion, selectV107DesktopRelease } from "../agent/src/v104/signer-state";
import { ffmpegRtspTransportArgs, parseCameraSource } from "../agent/src/v106/rtsp-transport";
import { mediaMtxPushConfig, windowsBridgeImageSha256 } from "../agent/src/v107/rtmp-bridge";

const fixtureId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const hash = (value: string) => createHash("sha256").update(value).digest("base64");
const publisher = (cameraId: string, address: string) => ({
  cameraId, address, publishPasswordSha256: hash(`synthetic-publish-${cameraId}`),
  readPasswordSha256: hash(`synthetic-read-${cameraId}`),
});
const run = promisify(execFile);

test("shared desktop input options preserve RTSP negotiation and verify RTMPS", () => {
  enableV106RuntimeVersion();
  assert.equal(parseCameraSource("rtmp://camera/live/feed"), null);
  selectV107DesktopRelease();
  enableV106RuntimeVersion();
  assert.equal(parseCameraSource("rtmp://camera/live/feed")?.protocol, "rtmp:");
  assert.equal(parseCameraSource("file:///etc/passwd"), null);
  assert.equal(parseCameraSource("rtmp://camera"), null);
  assert.deepEqual(ffmpegRtspTransportArgs("rtsp://camera/onvif1"), ["-rtsp_transport", "udp"]);
  assert.equal(parseCameraSource("rtmps://127.0.0.1/live/feed"), null);
  assert.equal(parseCameraSource("rtmps://0x7f000001/live/feed"), null);
  assert.throws(() => ffmpegRtspTransportArgs("rtmps://192.168.1.20/live/feed"));
  assert.deepEqual(ffmpegRtspTransportArgs("rtmps://camera.example/live/feed"), [
    "-protocol_whitelist", "rtmps,tls,tcp", "-tls_verify", "1", "-verifyhost", "camera.example",
  ]);
  assert.ok(!sanitizeFfmpegError("rtmps://camera/live/synthetic-secret?key=value failed").includes("synthetic-secret"));
});

test("bridge permits exact camera paths and private interface/publisher addresses", () => {
  const lan = { eth0: [{ address: "192.168.1.33", cidr: "192.168.1.33/24", netmask: "255.255.255.0",
    family: "IPv4" as const, mac: "", internal: false }] };
  const basic = { bindAddress: "192.168.1.33", publishers: [publisher(fixtureId, "192.168.1.34")] };
  const config = mediaMtxPushConfig(basic, lan);
  assert.equal(config.rtmpAddress, "192.168.1.33:1935");
  assert.equal(config.rtspAddress, "127.0.0.1:8554");
  assert.equal(config.pathDefaults.record, false);
  assert.deepEqual(config.authInternalUsers.map(({ ips, permissions }) => [ips, permissions]), [
    [["192.168.1.34"], [{ action: "publish", path: `live/${fixtureId}` }]],
    [["127.0.0.1"], [{ action: "read", path: `live/${fixtureId}` }]],
  ]);
  assert.throws(() => mediaMtxPushConfig({ ...basic, bindAddress: "0.0.0.0" }, lan));
  assert.throws(() => mediaMtxPushConfig({ ...basic, publishers: [publisher(fixtureId, "192.168.2.34")] }, lan));
  assert.throws(() => mediaMtxPushConfig({ ...basic, publishers: [...basic.publishers, ...basic.publishers] }, lan));
  assert.deepEqual(mediaMtxPushConfig(basic, lan, new Set([otherId])).paths, {});
});

test("Windows receiver accepts release signing metadata and pins the rest of the image", () => {
  const raw = Buffer.alloc(512);
  raw.write("MZ");
  raw.writeUInt32LE(128, 60);
  raw.writeUInt32LE(0x4550, 128);
  raw.writeUInt16LE(240, 148);
  raw.writeUInt16LE(0x20b, 152);
  raw.writeUInt32LE(16, 260);
  const signed = Buffer.concat([raw, Buffer.alloc(8, 1)]);
  signed.writeUInt32LE(1, 216);
  signed.writeUInt32LE(512, 296);
  signed.writeUInt32LE(8, 300);
  assert.equal(windowsBridgeImageSha256(signed), windowsBridgeImageSha256(raw));
  signed[500] = 1;
  assert.notEqual(windowsBridgeImageSha256(signed), windowsBridgeImageSha256(raw));
  signed.writeUInt32LE(511, 296);
  assert.throws(() => windowsBridgeImageSha256(signed));
});

const mediaMtx = process.env.MONITORIA_SYNTHETIC_MEDIAMTX;
async function availablePort(host: string) {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      const port = server.address();
      if (!port || typeof port === "string") return reject(new Error("socket address"));
      server.close((error) => error ? reject(error) : resolve(port.port));
    });
  });
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.kill("SIGKILL");
  });
}

test("synthetic H.264 camera authenticates, delivers real RTSP frames and reconnects via the same bridge", {
  skip: !mediaMtx, timeout: 70_000,
}, async () => {
  const address = Object.values(networkInterfaces()).flat().find(
    (entry) => entry?.family === "IPv4" && !entry.internal,
  )!.address;
  const publishPort = await availablePort(address);
  const readPort = await availablePort("127.0.0.1");
  const directory = await mkdtemp(path.join(tmpdir(), "monitoria-rtmp-"));
  const configFile = path.join(directory, "mediamtx.json");
  await writeFile(configFile, JSON.stringify(mediaMtxPushConfig({
    bindAddress: address, publishPort, readPort,
    publishers: [publisher(fixtureId, address), publisher(otherId, address)],
  })));
  const bridge = spawn(mediaMtx!, [configFile], { stdio: "ignore" });
  const argumentsForPublisher = (cameraId: string, password: string) => [
    "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=10", "-an",
    "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-g", "10", "-f", "flv",
    `rtmp://${address}:${publishPort}/live/${cameraId}?user=publish-${fixtureId}&pass=${password}`,
  ];
  const read = {
    ffmpegPath: "ffmpeg", ffprobePath: "ffprobe",
    rtspUrl: `rtsp://read-${fixtureId}:synthetic-read-${fixtureId}@127.0.0.1:${readPort}/live/${fixtureId}`,
    credentials: { username: `read-${fixtureId}`, password: `synthetic-read-${fixtureId}` },
  };
  let camera: ChildProcess | undefined;
  try {
    await delay(300);
    await assert.rejects(run("ffmpeg", argumentsForPublisher(fixtureId, "wrong"), { timeout: 5_000 }),
      (error: unknown) => /authentication failed/.test(String((error as { stderr?: unknown }).stderr)));
    await assert.rejects(run("ffmpeg", argumentsForPublisher(otherId, `synthetic-publish-${fixtureId}`), { timeout: 5_000 }),
      (error: unknown) => /authentication failed/.test(String((error as { stderr?: unknown }).stderr)));
    for (let attempt = 0; attempt < 2; attempt++) {
      camera = spawn("ffmpeg", argumentsForPublisher(fixtureId, `synthetic-publish-${fixtureId}`), { stdio: "ignore" });
      await delay(2500);
      const diagnostics: string[] = [];
      const result = await validateStream({ ...read, log: (message) => diagnostics.push(message) });
      assert.equal(result.success, true, diagnostics.join("\n"));
      assert.equal(result.firstFrameDecoded, true);
      await stop(camera);
      camera = undefined;
    }
  } finally {
    if (camera) await stop(camera);
    await stop(bridge);
    await rm(directory, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createRtmpKey, deriveRtmpSession, matchesRtmpPublisher, openRtmpPreview, sealRtmpPreview } from "../agent/src/v107/rtmp-capability";
import { RtmpBridge } from "../agent/src/v107/rtmp-bridge";
import { captureFrame } from "../agent/src/ffmpeg";
import type { PathLayout } from "../agent/src/paths";
import type { Logger } from "../agent/src/logger";

test("Windows RTMP guardian computes a fixed wide-command buffer bound without unresolved CRT helpers", async () => {
  const source = await readFile(new URL("../agent/native/dpapi.c", import.meta.url), "utf8");
  assert.match(source, /#include <stdlib\.h>/);
  assert.match(source, /_snwprintf_s\(command,\s*sizeof\(command\)\s*\/\s*sizeof\(command\[0\]\)/);
  assert.doesNotMatch(source, /_countof\(command\)/);
});

test("the dashboard and Agent derive the same isolated secret without transporting it", async () => {
  const browser = await createRtmpKey();
  const agent = await createRtmpKey();
  const other = await createRtmpKey();
  const a = await deriveRtmpSession(browser.privateKey, agent.publicKey, "one-session");
  const b = await deriveRtmpSession(agent.privateKey, browser.publicKey, "one-session");
  const c = await deriveRtmpSession(other.privateKey, agent.publicKey, "one-session");
  assert.equal(a.secret, b.secret);
  assert.notEqual(a.secret, c.secret);
  const second = await deriveRtmpSession(browser.privateKey, agent.publicKey, "two-sessions");
  assert.notEqual(second.secret, a.secret);
  const preview = { address: "192.168.1.3", port: 1935, image: "synthetic" };
  const sealed = await sealRtmpPreview(b.previewKey, preview);
  assert.ok(!sealed.includes(a.secret) && !sealed.includes(preview.address));
  assert.deepEqual(await openRtmpPreview(a.previewKey, sealed), preview);
  await assert.rejects(openRtmpPreview(c.previewKey, sealed));
});

test("Mibo suffix compatibility requires the intact secret as a whole segment", () => {
  const secret = "a".repeat(43);
  assert.equal(matchesRtmpPublisher(`live/${secret}`, secret), true);
  assert.equal(matchesRtmpPublisher(`live/${secret}/liveStream_fixture_0_0`, secret), true);
  for (const invalid of ["live/liveStream_fixture", `live/${secret}x`, `live/${secret}/liveStream_fixture/extra`, `other/${secret}`]) {
    assert.equal(matchesRtmpPublisher(invalid, secret), false);
  }
});

test("pinned MediaMTX receives real video, reloads without disconnecting another camera, and revokes one path", {
  skip: !process.env.MONITORIA_MEDIAMTX_PATH,
  timeout: 65_000,
}, async () => {
  const nic = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === "IPv4" && !entry.internal && /^172\.(1[6-9]|2[0-9]|3[01])\./.test(entry.address));
  assert.ok(nic);
  const root = await mkdtemp(path.join(tmpdir(), "monitoria-rtmp-test-"));
  const logger: Logger = { warn() {}, debug() {}, info() {}, error() {}, log() {}, async flush() {} };
  const bridge = new RtmpBridge({ root, restricted: true } as PathLayout, logger, true);
  const lan = { address: nic.address, subnet: `${nic.address}/32`, publishPort: 19350 };
  const first = { secret: "A".repeat(43), readPassword: "B".repeat(43) };
  const second = { secret: "C".repeat(43), readPassword: "D".repeat(43) };
  const children: ReturnType<typeof spawn>[] = [];
  const publish = (resource: string) => {
    const proc = spawn("ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=10",
      "-threads", "1", "-c:v", "libx264", "-g", "10", "-tune", "zerolatency", "-f", "flv",
      `rtmp://${lan.address}:${lan.publishPort}/${resource}`,
    ], { stdio: "ignore" });
    children.push(proc);
    return proc;
  };
  async function read(publisher: typeof first) {
    for (let i = 0; i < 35; i++) {
      const url = await bridge.managedReadUrl(publisher);
      if (url) return url;
      await wait(200);
    }
    assert.fail("Expected a single live path");
  }
  try {
    bridge.authorize([], true);
    assert.equal(await bridge.configureManaged(lan, [first]), true);
    let a = publish(`live/${first.secret}`);
    const wrong = publish(`live/${"X".repeat(43)}`);
    const firstUrl = await read(first);
    const frame = await captureFrame("ffmpeg", firstUrl, "rtmp-fixture", { maxWidth: 320 });
    try { assert.ok((await readFile(frame.path)).length > 1024); }
    finally { await rm(frame.path); }

    assert.equal(await bridge.configureManaged(lan, [first, second]), true);
    const b = publish(`live/${second.secret}/liveStream_fixture_0_0`);
    const secondUrl = await read(second);
    assert.match(secondUrl, /\/liveStream_fixture_0_0$/);
    const secondFrame = await captureFrame("ffmpeg", secondUrl, "rtmp-fixture-two", { maxWidth: 320 });
    try { assert.ok((await readFile(secondFrame.path)).length > 1024); }
    finally { await rm(secondFrame.path); }
    assert.equal(a.exitCode, null);
    assert.equal(await read(first), firstUrl);
    assert.notEqual(wrong.exitCode, null);

    a.kill();
    await wait(500);
    a = publish(`live/${first.secret}`);
    assert.equal(await read(first), firstUrl);
    assert.equal(await bridge.configureManaged(lan, [second]), true);
    const revoked = publish(`live/${first.secret}`);
    await wait(1000);
    assert.notEqual(revoked.exitCode, null);
    assert.equal(await bridge.managedReadUrl(first), null);
    assert.equal(b.exitCode, null);
    assert.equal(await read(second), secondUrl);
  } finally {
    for (const proc of children) proc.kill();
    bridge.stop();
    await rm(root, { recursive: true, force: true });
  }
});

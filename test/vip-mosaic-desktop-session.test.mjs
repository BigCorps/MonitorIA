import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopSession } from "../tools/vip-mosaic-simulator/desktop-session.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("desktop reports enrollment, fresh capture and actual observation separately", async () => {
  let now = 20_000;
  let connected = true;
  let requests = 0;
  const desktop = createDesktopSession(async () => ({
    async pairingStatus() {
      requests++;
      if (!connected) throw new Error("unavailable");
      return true;
    },
  }), () => now);

  assert.deepEqual(desktop.read(undefined, undefined), {
    capture: "unavailable", paired: false, connection: "checking", monitoring: false,
  });
  await tick();
  assert.equal(desktop.read({ selecting: true }, undefined).capture, "waiting");
  const current = { ready: true, capturedAtMs: now };
  assert.deepEqual(desktop.read(current, undefined), {
    capture: "available", paired: true, connection: "connected", monitoring: false,
  });
  assert.equal(desktop.read(current, { observing: true }).monitoring, true);
  assert.equal(desktop.read(current, { observing: true, reconfirm: true }).monitoring, false);
  assert.equal(requests, 1);

  now += 16_000;
  connected = false;
  desktop.read(current, undefined);
  await tick();
  const offline = desktop.read(current, { observing: true });
  assert.equal(offline.paired, true);
  assert.equal(offline.connection, "unavailable");
  assert.equal(offline.monitoring, false);
  assert.equal(requests, 2);
});

test("a late unpaired response cannot overwrite a successful enrollment", async () => {
  let finish;
  const desktop = createDesktopSession(async () => ({
    pairingStatus: () => new Promise((resolve) => { finish = resolve; }),
  }), () => 20_000);
  const current = { ready: true, capturedAtMs: 20_000 };
  desktop.read(current, undefined);
  await tick();
  desktop.markPaired();
  finish(false);
  await tick();
  assert.equal(desktop.read(current, undefined).paired, true);
});

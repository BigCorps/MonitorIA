import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { POST as SYNC } from "../app/api/protect/installation/sync/route";
import { protectInventoryInput } from "../src/protect/inventory";
import { GET } from "../app/api/protect/installation/config/route";
import { POST } from "../app/api/protect/installation/pair/route";
import { newProtectPairingCode } from "../src/protect/installation";

const endpoint = "https://preview.example/api/protect/installation/";

test("Protect installation endpoints stay closed in production and reject invalid preview credentials", async (t) => {
  const flags = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    MONITORIA_PROTECT_COMMERCIAL_PREVIEW: process.env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW,
    MONITORIA_PROTECT_INSTALLATION_PREVIEW: process.env.MONITORIA_PROTECT_INSTALLATION_PREVIEW,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(flags)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW = "true";
  process.env.MONITORIA_PROTECT_INSTALLATION_PREVIEW = "true";
  process.env.VERCEL_ENV = "production";
  assert.equal((await GET(new Request(endpoint + "config"))).status, 404);
  assert.equal((await SYNC(new Request(endpoint + "sync", { method: "POST" }))).status, 404);
  assert.equal((await POST(new Request(endpoint + "pair", { method: "POST" }))).status, 404);

  process.env.VERCEL_ENV = "preview";
  assert.equal((await SYNC(new Request(endpoint + "sync", { method: "POST" }))).status, 401);
  const invalidInventory = JSON.stringify({ site_id: randomUUID(), complete: true, sequence: 1, devices: [{ mac: "private" }] });
  assert.equal((await SYNC(new Request(endpoint + "sync", {
    method: "POST", body: invalidInventory,
    headers: { Authorization: "Bearer mtp_" + "a".repeat(43), "content-length": String(Buffer.byteLength(invalidInventory)) },
  }))).status, 400);
  assert.equal((await GET(new Request(endpoint + "config", { headers: { Authorization: "Bearer wrong" } }))).status, 401);
  const body = JSON.stringify({ code: newProtectPairingCode() });
  const invalidSize = await POST(new Request(endpoint + "pair", {
    method: "POST", body, headers: { "content-length": String(Buffer.byteLength(body) - 1) },
  }));
  assert.equal(invalidSize.status, 400);
  assert.equal(invalidSize.headers.get("cache-control"), "no-store");
});


test("inventory rejects duplicate IDs, local network data and invalid observations", () => {
  const device = { id: randomUUID(), name: "Caixa", operator: "", state: "unknown", paused_until: 0, last_detection: null, revision: 0 };
  const body = { site_id: randomUUID(), sequence: 1, captured_at: 1000, network: "unknown", complete: true, removed_ids: [], events: [], devices: [device] };
  assert.equal(protectInventoryInput.safeParse(body).success, true);
  assert.equal(protectInventoryInput.safeParse({ ...body, removed_ids: [device.id] }).success, false);
  assert.equal(protectInventoryInput.safeParse({ ...body, devices: [device, { ...device, id: device.id.toUpperCase() }] }).success, false);
  assert.equal(protectInventoryInput.safeParse({ ...body, devices: [{ ...device, ip: "192.168.0.1" }] }).success, false);
  assert.equal(protectInventoryInput.safeParse({ ...body, devices: [{ ...device, state: "stolen" }] }).success, false);
});

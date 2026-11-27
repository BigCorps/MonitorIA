import assert from "node:assert/strict";
import test from "node:test";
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
  assert.equal((await POST(new Request(endpoint + "pair", { method: "POST" }))).status, 404);

  process.env.VERCEL_ENV = "preview";
  assert.equal((await GET(new Request(endpoint + "config", { headers: { Authorization: "Bearer wrong" } }))).status, 401);
  const body = JSON.stringify({ code: newProtectPairingCode() });
  const invalidSize = await POST(new Request(endpoint + "pair", {
    method: "POST", body, headers: { "content-length": String(Buffer.byteLength(body) - 1) },
  }));
  assert.equal(invalidSize.status, 400);
  assert.equal(invalidSize.headers.get("cache-control"), "no-store");
});

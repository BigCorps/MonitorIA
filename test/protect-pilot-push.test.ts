import assert from "node:assert/strict";
import { protectPilotToken, verifyProtectPilotToken } from "../src/lib/protect-pilot-pairing";
import test from "node:test";
import { POST } from "../app/api/protect/pilot/push/route";

test("pilot push closes outside its configured scope and rejects invalid events", async (context) => {
  const original = { ...process.env };
  const settings = {
    VERCEL_ENV: "preview",
    MONITORIA_PROTECT_PILOT_EXPIRES_AT: new Date(Date.now() + 600_000).toISOString(),
    MONITORIA_PROTECT_PILOT_SITE_ID: "11111111-1111-4111-8111-111111111111",
    MONITORIA_PROTECT_PILOT_BINDING_ID: "22222222-2222-4222-8222-222222222222",
    MONITORIA_PROTECT_PILOT_PUSH_ORIGIN: "https://monitoria.cam",
    MONITORIA_PUSH_IDENTITY_SECRET: "synthetic".repeat(4),
    ONESIGNAL_STANDARD_REST_API_KEY: "synthetic",
  };
  context.after(() => {
    for (const key of Object.keys(settings)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  Object.assign(process.env, settings);
  const token = protectPilotToken(settings.MONITORIA_PUSH_IDENTITY_SECRET, settings.MONITORIA_PROTECT_PILOT_SITE_ID,
    "44444444-4444-4444-8444-444444444444", settings.MONITORIA_PROTECT_PILOT_BINDING_ID, Date.parse(settings.MONITORIA_PROTECT_PILOT_EXPIRES_AT));
  assert.equal(verifyProtectPilotToken("Bearer " + token, settings.MONITORIA_PUSH_IDENTITY_SECRET,
    settings.MONITORIA_PROTECT_PILOT_SITE_ID, "55555555-5555-4555-8555-555555555555",
    Date.parse(settings.MONITORIA_PROTECT_PILOT_EXPIRES_AT), Date.now()), null);
  const valid = { id: "33333333-3333-4333-8333-333333333333", at: Math.floor(Date.now() / 1000), kind: "test" };

  function request(event: object, authorization = token) {
    const body = JSON.stringify(event);
    return new Request("https://example.test/api/protect/pilot/push", {
      method: "POST", headers: { authorization: "Bearer " + authorization, "content-length": String(Buffer.byteLength(body)) }, body,
    });
  }

  assert.equal((await POST(request(valid, "b".repeat(64)))).status, 404);
  assert.equal((await POST(request({ ...valid, at: valid.at - 100 }))).status, 400);
  assert.equal((await POST(request({ ...valid, recipient: "different" }))).status, 400);
  assert.equal((await POST(request({ ...valid, kind: "custom" }))).status, 400);
  process.env.MONITORIA_PROTECT_PILOT_EXPIRES_AT = new Date(Date.now() - 600_000).toISOString();
  assert.equal((await POST(request(valid))).status, 404);
  process.env.MONITORIA_PROTECT_PILOT_EXPIRES_AT = settings.MONITORIA_PROTECT_PILOT_EXPIRES_AT;
  process.env.VERCEL_ENV = "production";
  assert.equal((await POST(request(valid))).status, 404);
});

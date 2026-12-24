import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { GET } from "../app/api/agent/v2/clips/pending/route";
import { authenticateAgent } from "../src/lib/agent-auth";
import { generateInstallationIdentity, signInstallationRequest } from "../src/lib/agent-installation-proof";

const path = "/api/agent/v2/clips/pending";
const id = "88000000-0000-4000-8000-000000000001";
const organization = "88000000-0000-4000-8000-000000000002";
const identity = generateInstallationIdentity();
const desktop = { agent_id: id, key_id: identity.keyId, public_key_pem: identity.publicKeyPem, installation_platform: "desktop" };

function poll(route = path, signed = true) {
  const proof = signInstallationRequest({ ...identity, agentId: id, method: "GET", pathAndQuery: route, body: Buffer.alloc(0) });
  return new NextRequest("https://monitoria.cam" + route, { headers: {
    Authorization: "Bearer synthetic",
    ...(signed ? { "x-monitoria-installation-proof": Buffer.from(JSON.stringify(proof)).toString("base64url") } : {}),
  } });
}

test("clip polls skip only an explicit empty projection after authentication, with no reuse across requests", async t => {
  const env = { ...process.env };
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; process.env = env; });
  process.env.MONITORIA_AGENT_SECRET = "synthetic-only-clip-query-check-do-not-use";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9973";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-test";
  process.env.MONITORIA_ANDROID_CONVENTIONAL_ENABLED = "true";
  const agent: Record<string, unknown> = { id, organization_id: organization, installation: desktop };
  let queue: unknown = [];
  let denied = false, schemaError = false, outage = false;
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.hostname, "127.0.0.1");
    const query = url.searchParams;
    const name = url.pathname.slice("/rest/v1/".length);
    calls.push(name);
    if (name === "agents") {
      const fields = query.get("select") ?? "";
      assert.equal(query.get("status"), "neq.disabled");
      assert.match(query.get("agent_token_hash") ?? "", /^eq\.[0-9a-f]{64}$/);
      assert.match(fields, /installation:agent_installation_keys!/);
      if (outage) return Response.json({ code: "57014" }, { status: 500 });
      if (denied) return Response.json([]);
      if (!fields.includes("clip_queue:")) {
        assert.ok(fields.includes("metadata"));
        assert.equal(query.has("clip_queue.status"), false);
        return Response.json([{ ...agent, metadata: { other: true } }]);
      }
      assert.ok(!fields.includes("metadata") && !fields.includes("!inner"));
      assert.ok(fields.includes("clip_queue:clip_generation_requests!clip_generation_requests_agent_id_fkey(status)"));
      assert.equal(query.get("clip_queue.status"), "in.(pending,uploading)");
      assert.equal(query.get("clip_queue.limit"), "1");
      assert.equal(query.get("or"), null);
      const condition = query.get("clip_queue.or") ?? "";
      const expected = "(status.eq.uploading,attempt_count.gte.20,next_attempt_at.is.null,next_attempt_at.lte.";
      assert.ok(condition.startsWith(expected) && condition.endsWith(")"));
      const horizon = Date.parse(condition.slice(expected.length,-1));
      assert.ok(horizon > Date.now()+45_000 && horizon <= Date.now()+60_000);
      if (schemaError) return Response.json({ code: "PGRST200" }, { status: 400 });
      return Response.json([{ ...agent, clip_queue: queue }]);
    }
    if (name === "agent_installation_nonces") return new Response(null, { status: 201 });
    if (name === "rpc/claim_monitoria_clip_request") {
      assert.deepEqual(await request.json(), { p_agent_id: id, p_organization_id: organization, p_lease_seconds: 900 });
      return Response.json([]);
    }
    if (name === "rpc/claim_android_monitoria_clip_request") return Response.json([]);
    throw Error("unexpected request");
  };

  const check = async (expected: string[], status = 200, request = poll()) => {
    calls.length = 0;
    const result = await GET(request);
    assert.equal(result.status, status);
    assert.deepEqual(calls, expected);
    if (status === 200) {
      assert.equal(result.headers.get("cache-control"), "no-store");
      assert.deepEqual(await result.json(), { ok: true, request: null });
    }
  };
  const verified = ["agents", "agent_installation_nonces"];
  const claim = "rpc/claim_monitoria_clip_request";
  await check(verified);
  for (queue of [[{ status: "pending" }], [{ status: "uploading" }], undefined, null, {}, false]) {
    await check([...verified, claim]);
  }
  queue = [];
  schemaError = true;
  await check(["agents", ...verified, claim]);
  schemaError = false;
  outage = true;
  await check(["agents"], 503);
  outage = false;
  denied = true;
  await check(["agents"], 401);
  denied = false;
  await check(["agents"], 401, poll(path, false));

  const other = await authenticateAgent(poll("/api/agent/config"));
  assert.deepEqual(other?.metadata, { other: true });
  assert.equal(other?.clipClaimIdle, undefined);
  agent.installation = { ...desktop, installation_platform: "android-conventional" };
  agent.android_conventional = true;
  await check([...verified, "rpc/claim_android_monitoria_clip_request"]);
  agent.installation = null;
  await check(["agents"], 401);
  agent.android_conventional = false;
  await check(["agents"]); // Desktop legacy, no key enrolled.
});

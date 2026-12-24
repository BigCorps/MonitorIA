import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { hashAgentToken } from "../src/lib/agent-security";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../agent/src/v104/request-proof";

register(new URL("./support/server-only-conditions.mjs", import.meta.url));

const AGENT_ID = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const ORG = "60d4db35-af88-46d9-80c4-2933fb9d6b45";
const SITE = "932ac7be-e8c9-4526-a107-3be50dde5755";
const TOKEN = "mta_local-disposable-e2e-token";
const BASE = "https://monitoria.cam";
const INSTALLATION_PROOF_HEADER = "x-monitoria-installation-proof";

type Row = Record<string, unknown>;
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** In-memory PostgREST transport backed by the REAL v104 PostgreSQL migration. */
function fakePostgrest(db: PGlite): typeof fetch {
  return async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    assert.equal(url.hostname, "127.0.0.1", "no outbound calls to production");
    assert.ok(url.pathname.startsWith("/rest/v1/"), `unrecognized API: ${url.pathname}`);
    const table = url.pathname.split("/")[3];
    const rpc = url.pathname.split("/")[4];

    if (table === "rpc" && rpc === "rotate_agent_installation_key") {
      const data = await req.json() as Record<string, string>;
      const out = await db.query<{ rotated: boolean }>(
        "SELECT public.rotate_agent_installation_key($1::uuid,$2::text,$3::text,$4::text) AS rotated",
        [data.p_agent_id, data.p_prior_key_id, data.p_new_key_id, data.p_new_public_key_pem],
      );
      return json(out.rows[0]?.rotated ?? false);
    }
    if (!new Set([
      "agents", "agent_installation_keys",
      "agent_installation_enrollment_grants",
      "agent_installation_recovery_grants", "agent_installation_nonces",
    ]).has(table)) throw new Error(`Unexpected PostgREST table ${table}`);

    if (req.method === "POST") {
      const data = await req.json() as Row;
      const fields = Object.keys(data);
      assert.ok(fields.length > 0);
      const names = fields.map((key, i) => `"${key}"=$${i + 1}`);
      void names;
      const params = fields.map(key => data[key]);
      try {
        await db.query(
          `INSERT INTO public."${table}" (${fields.map(k => `"${k}"`).join(",")})
           VALUES (${fields.map((_, i) => `$${i + 1}`).join(",")})`,
          params,
        );
        return json(null, 201);
      } catch (error) {
        const pg = error as { code?: string; message?: string };
        return json({ code: pg.code ?? "PGRST500", message: pg.message ?? "DB failed" }, 409);
      }
    }

    if (req.method !== "GET") throw new Error(`Unexpected PostgREST method ${req.method}`);
    const filters: string[] = [];
    const values: string[] = [];
    for (const [field, condition] of url.searchParams) {
      if (field === "select") continue;
      const match = condition.match(/^(eq|neq|gt)\.(.+)$/);
      if (!match) throw new Error(`Unknown filter ${field}=${condition}`);
      const operator = match[1] === "eq" ? "=" : match[1] === "neq" ? "<>" : ">";
      filters.push(`"${field}" ${operator} $${values.length + 1}`);
      values.push(match[2]!);
    }
    const rows = await db.query<Row>(
      `SELECT * FROM public."${table}"${filters.length ? " WHERE " + filters.join(" AND ") : ""}`,
      values,
    );
    const preferredSingle = req.headers.get("accept")?.includes("vnd.pgrst.object");
    const data = rows.rows.map(row => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value]),
    ));
    if (preferredSingle) {
      if (data.length === 1) return json(data[0]);
      return json({
        code: "PGRST116",
        details: "The result contains 0 rows",
        message: "JSON object requested, multiple (or no) rows returned",
      }, 406);
    }
    return json(data);
  };
}

test("real Next.js enrollment and recovery HTTP handlers with ephemeral PostgreSQL, no paid staging", async () => {
  const originalEnv = {
    AGENT_V104_PUBLIC_ENROLLMENT_ENABLED: process.env.AGENT_V104_PUBLIC_ENROLLMENT_ENABLED,
    AGENT_V104_INSTALLATION_PILOT_AGENT_IDS: process.env.AGENT_V104_INSTALLATION_PILOT_AGENT_IDS,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    MONITORIA_AGENT_SECRET: process.env.MONITORIA_AGENT_SECRET,
    AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED: process.env.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED,
    AGENT_V104_INSTALLATION_RECOVERY_ENABLED: process.env.AGENT_V104_INSTALLATION_RECOVERY_ENABLED,
  };
  const originalFetch = globalThis.fetch;
  const db = new PGlite();
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9973";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "local-mock-do-not-use-in-production";
    process.env.MONITORIA_AGENT_SECRET = "local-agent-hmac-32-chars-do-not-publish-000000";
    delete process.env.AGENT_V104_INSTALLATION_PILOT_AGENT_IDS;
    delete process.env.AGENT_V104_PUBLIC_ENROLLMENT_ENABLED;
    delete process.env.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED;
    delete process.env.AGENT_V104_INSTALLATION_RECOVERY_ENABLED;

    await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
    await db.exec(`CREATE TABLE public.agents (
      id uuid PRIMARY KEY, organization_id uuid, site_id uuid, name text,
      version text, metadata jsonb, status text, agent_token_hash text
    );`);
    await db.query(
      "INSERT INTO public.agents(id, organization_id, site_id, name, version, metadata, status, agent_token_hash) VALUES ($1,$2,$3,'CI Agent','1.0.4','{}','online',$4)",
      [AGENT_ID, ORG, SITE, hashAgentToken(TOKEN)],
    );
    await db.exec(await readFile(
      new URL("../supabase/migrations/20261018152120_agent_v104_installation_proof.sql", import.meta.url),
      "utf8",
    ));
    // The later Android migration adds this mandatory column to desktop keys too.
    await db.exec("ALTER TABLE public.agent_installation_keys ADD COLUMN installation_platform text NOT NULL DEFAULT 'desktop'");
    const healthyFetch = fakePostgrest(db);
    let outage = "";
    let noncePosts = 0;
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init);
      const table = new URL(req.url).pathname.split("/")[3];
      if (table === "agent_installation_nonces" && req.method === "POST") noncePosts++;
      if (outage === "network" && table === "agent_installation_nonces") throw new Error("private details");
      if (table === outage) return new Response("private details", { status: 522 });
      return healthyFetch(req);
    };
    async function unavailable(response: Response) {
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("retry-after"), "30");
      assert.deepEqual(await response.json(), { ok: false, error: "agent_auth_unavailable" });
    }

    // Import actual Next.js route handlers with the local-only fake API live.
    const [enroll, recover, auth] = await Promise.all([
      import("../app/api/agent/installation/enroll/route"),
      import("../app/api/agent/installation/recover/route"),
      import("../src/lib/agent-auth"),
    ]);

    const key = generateInstallationIdentity();
    const replacement = generateInstallationIdentity();
    const enrollUrl = BASE + "/api/agent/installation/enroll";
    const recoverUrl = BASE + "/api/agent/installation/recover";
    function signedRequest(
      url: string, payload: Row, identity = key,
      bearer = TOKEN,
    ): NextRequest {
      const body = JSON.stringify(payload);
      const proof = signInstallationHttpRequest({
        agentId: AGENT_ID, keyId: identity.keyId, privateKeyPem: identity.privateKeyPem,
      }, "POST", url, body);
      return new NextRequest(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`,
          [INSTALLATION_PROOF_HEADER]: encodeInstallationProofHeader(proof),
        },
        body,
      });
    }

    const first = { keyId: key.keyId, publicKeyPem: key.publicKeyPem };
    assert.equal((await enroll.POST(signedRequest(enrollUrl, first))).status, 503,
      "new enrollment must be default-disabled");
    process.env.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED = "true";
    assert.equal((await enroll.POST(signedRequest(enrollUrl, first))).status, 403,
      "bearer+key without operator grant must be denied");

    await db.query(
      "INSERT INTO public.agent_installation_enrollment_grants(agent_id,expires_at) VALUES ($1,now()+interval '30 minutes')",
      [AGENT_ID],
    );
    assert.equal((await enroll.POST(signedRequest(enrollUrl, first))).status, 403,
      "even a valid grant cannot enroll outside an explicit pilot");
    assert.equal((await db.query("SELECT * FROM public.agent_installation_keys")).rows.length, 0);
    process.env.AGENT_V104_PUBLIC_ENROLLMENT_ENABLED = "true";
    await db.query("DELETE FROM public.agent_installation_enrollment_grants WHERE agent_id=$1", [AGENT_ID]);
    assert.equal((await enroll.POST(signedRequest(enrollUrl, first))).status, 403,
      "public scope must still reject bearer and key without server grant");
    await db.query("INSERT INTO public.agent_installation_enrollment_grants(agent_id,created_at,expires_at) VALUES ($1,now()-interval '2 minutes',now()-interval '1 minute')", [AGENT_ID]);
    assert.equal((await enroll.POST(signedRequest(enrollUrl, first))).status, 403,
      "public scope must reject expired pairing grants");
    await db.query("UPDATE public.agent_installation_enrollment_grants SET expires_at=now()+interval '30 minutes' WHERE agent_id=$1", [AGENT_ID]);
    outage = "agent_installation_nonces";
    await unavailable(await enroll.POST(signedRequest(enrollUrl, first)));
    assert.equal((await db.query("SELECT * FROM public.agent_installation_keys")).rows.length, 0);
    outage = "";
    const enrolled = await enroll.POST(signedRequest(enrollUrl, first));
    assert.equal(enrolled.status, 201, await enrolled.text());
    const duplicate = await enroll.POST(signedRequest(enrollUrl, first));
    assert.equal(duplicate.status, 200, "lost response can retry with a fresh signed request");
    process.env.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED = "false";
    delete process.env.AGENT_V104_PUBLIC_ENROLLMENT_ENABLED;
    delete process.env.AGENT_V104_INSTALLATION_PILOT_AGENT_IDS;
    const stillBound = await enroll.POST(signedRequest(enrollUrl, first));
    assert.equal(stillBound.status, 200, "paused onboarding cannot disable existing PoP");

    for (outage of ["agents", "agent_installation_keys", "agent_installation_nonces", "network"]) {
      await unavailable(await enroll.POST(signedRequest(enrollUrl, first)));
    }
    outage = "";
    assert.equal((await enroll.POST(signedRequest(enrollUrl, first, key, "bad-token"))).status, 401);
    const fresh = signedRequest(enrollUrl, first);
    const replay = new NextRequest(fresh.clone());
    const before = noncePosts;
    assert.equal((await enroll.POST(fresh)).status, 200);
    assert.equal((await enroll.POST(replay)).status, 401);
    assert.equal(noncePosts - before, 2, "replay must reach the real UNIQUE constraint");

    const valid = signedRequest(BASE + "/api/agent/heartbeat", { queuedEvents: 2 });
    const authenticated = await auth.authenticateAgent(valid);
    assert.equal(authenticated?.id, AGENT_ID);
    assert.equal(await auth.authenticateAgent(valid), null, "nonce replay must be blocked");
    const bearerOnly = new NextRequest(BASE + "/api/agent/config", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(await auth.authenticateAgent(bearerOnly), null);

    const recoveryBody = { priorKeyId: key.keyId,
      keyId: replacement.keyId, publicKeyPem: replacement.publicKeyPem };
    assert.equal((await recover.POST(signedRequest(recoverUrl, recoveryBody, replacement))).status, 503,
      "replacement should be paused by default");
    process.env.AGENT_V104_INSTALLATION_RECOVERY_ENABLED = "true";
    assert.equal((await recover.POST(signedRequest(recoverUrl, recoveryBody, replacement))).status, 403);
    await db.query(
      "INSERT INTO public.agent_installation_recovery_grants(agent_id,prior_key_id,expires_at) VALUES ($1,$2,now()+interval '15 minutes')",
      [AGENT_ID, key.keyId],
    );
    const wrongSigner = await recover.POST(signedRequest(recoverUrl, recoveryBody, key));
    assert.equal(wrongSigner.status, 401, "proof must be signed by proposed replacement key");
    for (outage of ["agents", "agent_installation_nonces"]) {
      await unavailable(await recover.POST(signedRequest(recoverUrl, recoveryBody, replacement)));
    }
    outage = "";
    assert.equal((await db.query<{key_id:string}>("SELECT key_id FROM public.agent_installation_keys")).rows[0]?.key_id, key.keyId);
    const rotated = await recover.POST(signedRequest(recoverUrl, recoveryBody, replacement));
    assert.equal(rotated.status, 201, await rotated.text());
    assert.equal((await recover.POST(signedRequest(recoverUrl, recoveryBody, replacement))).status, 200,
      "lost ACK of a completed rotation must be safely retryable");
    assert.equal(await auth.authenticateAgent(
      signedRequest(BASE + "/api/agent/heartbeat", { queuedEvents: 0 }, key),
    ), null, "old private key cannot authenticate after rotation");
    assert.equal((await auth.authenticateAgent(
      signedRequest(BASE + "/api/agent/heartbeat", { queuedEvents: 0 }, replacement),
    ))?.id, AGENT_ID);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.close();
  }
});

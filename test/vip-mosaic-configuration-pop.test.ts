import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { generateInstallationIdentity, signInstallationRequest } from "../src/lib/agent-installation-proof";
import { INSTALLATION_PROOF_HEADER } from "../src/lib/agent-proof-request";
import { VIP_MOSAIC_CONFIGURATION_PATH } from "../src/lib/vip-mosaic-configuration";
import { installMosaicCapacityFixture } from "./support/vip-mosaic-capacity-db";
import { installMosaicDatabaseFixture } from "./support/vip-mosaic-database";
import { installMosaicPublicationFixture } from "./support/vip-mosaic-publication-db";

register(new URL("./support/server-only-conditions.mjs", import.meta.url));

test("VIP Mosaic configuration requires signed PoP, isolates tenants and claims the nonce once in PostgreSQL", async (t) => {
  const db = new PGlite();
  const env = {
    MONITORIA_VIP_MOSAIC_PAIRING_ENABLED: "true",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "local-vip-mosaic-configuration-test",
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  try {
    await installMosaicDatabaseFixture(db);
    await installMosaicPublicationFixture(db);
    await installMosaicCapacityFixture(db);
    await db.exec("grant usage on schema private to service_role");

    async function createInstallation(hashCharacter: string) {
      const org = randomUUID(), site = randomUUID(), project = randomUUID(), agentId = randomUUID(), camera = randomUUID();
      const identity = generateInstallationIdentity();
      await db.query("insert into organizations values ($1)", [org]);
      await db.query("insert into sites(id,organization_id) values ($1,$2)", [site, org]);
      await db.query("insert into vip_projects values ($1,$2,'installing')", [project, org]);
      await db.query(`insert into vip_mosaic_pilots(organization_id,project_id,enabled,camera_limit,starts_at,ends_at,budget_usd,setup_site_id)
        values ($1,$2,true,12,now()-interval '1 hour',now()+interval '1 hour',1,$3)`, [org, project, site]);
      await db.query("insert into cameras(id,organization_id,site_id,status) values ($1,$2,$3,'active')", [camera, org, site]);
      const pairingHash = hashCharacter.repeat(64);
      await db.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values ($1,$2,$3,now()+interval '10 minutes')",
        [pairingHash, org, site]);
      const paired = await db.query<{ ok: boolean }>("select pair_vip_mosaic_installation($1,$2,$3,$4) as ok",
        [pairingHash, agentId, identity.keyId, identity.publicKeyPem]);
      assert.equal(paired.rows[0]?.ok, true);
      return { ...identity, agentId, camera };
    }
    const local = await createInstallation("a");
    const other = await createInstallation("b");
    await db.exec("set role service_role");

    let rpcCalls = 0;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, env.NEXT_PUBLIC_SUPABASE_URL, "the route must stay in the isolated fixture");
      if (url.pathname === "/rest/v1/agent_installation_keys" && request.method === "GET") {
        const scoped = url.searchParams.get("agent_id");
        assert.match(scoped ?? "", /^eq\.[0-9a-f-]{36}$/);
        const keys = await db.query("select key_id, public_key_pem from agent_installation_keys where agent_id=$1", [scoped!.slice(3)]);
        return Response.json(keys.rows);
      }
      assert.equal(url.pathname, "/rest/v1/rpc/read_vip_mosaic_configuration");
      assert.equal(request.method, "POST");
      const { p_agent_id, p_key_id, p_nonce, p_timestamp_ms } = await request.json();
      rpcCalls++;
      const loaded = await db.query<{ configuration: unknown }>("select read_vip_mosaic_configuration($1,$2,$3,$4) as configuration",
        [p_agent_id, p_key_id, p_nonce, p_timestamp_ms]);
      return Response.json(loaded.rows[0]?.configuration ?? null);
    });

    const { GET } = await import("../app/api/agent/vip-mosaic/configuration/route");
    const origin = "https://example.test";
    const signed = (agent: typeof local, options: Partial<Parameters<typeof signInstallationRequest>[0]> = {}, query = "") => {
      const proof = signInstallationRequest({
        ...agent, method: "GET", pathAndQuery: VIP_MOSAIC_CONFIGURATION_PATH + query, body: Buffer.alloc(0), ...options,
      });
      return new Request(origin + VIP_MOSAIC_CONFIGURATION_PATH + query, {
        headers: { [INSTALLATION_PROOF_HEADER]: Buffer.from(JSON.stringify(proof)).toString("base64url") },
      });
    };
    assert.equal((await GET(new Request(origin + VIP_MOSAIC_CONFIGURATION_PATH))).status, 401);
    assert.equal((await GET(signed(local, { privateKeyPem: other.privateKeyPem }))).status, 401);
    assert.equal((await GET(signed(local, { agentId: other.agentId }))).status, 401);
    assert.equal((await GET(signed(local, { method: "POST" }))).status, 401);
    assert.equal((await GET(signed(local, { timestampMs: Date.now() - 120_000 }))).status, 401);
    assert.equal((await GET(signed(local, {}, "?organization=" + other.agentId))).status, 401);
    assert.equal(rpcCalls, 0, "invalid signatures and targets must never reach the authorization RPC");

    const replayed = signed(local);
    const responses = await Promise.all([GET(replayed), GET(replayed)]);
    assert.deepEqual(responses.map(result => result.status).sort(), [200, 403]);
    const success = responses.find(result => result.status === 200)!;
    assert.equal(success.headers.get("cache-control"), "no-store");
    const { configuration } = await success.json();
    assert.deepEqual(configuration.cameras.map((item: { id: string }) => item.id), [local.camera]);
    assert.equal(configuration.setupOnly, true);
    assert.equal(configuration.fixedPilotApproved, false);
    const foreign = await GET(signed(other));
    assert.equal(foreign.status, 200);
    const { configuration: foreignConfiguration } = await foreign.json();
    assert.deepEqual(foreignConfiguration.cameras.map((item: { id: string }) => item.id), [other.camera]);
    const recorded = await db.query<{ n: number }>("select count(*)::int n from agent_installation_nonces");
    assert.equal(recorded.rows[0]?.n, 2);
    const grant = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('authenticated','read_vip_mosaic_configuration(uuid,text,text,bigint)','execute') allowed",
    );
    assert.equal(grant.rows[0]?.allowed, false);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.close();
  }
});

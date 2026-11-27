import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { redeemVipMosaicPairing, VIP_MOSAIC_PAIR_PATH } from "../src/lib/vip-mosaic-pairing";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../agent/src/v104/request-proof";
import { installMosaicDatabaseFixture } from "./support/vip-mosaic-database";

test("redeems a bound VIP code atomically and leaves the Standard installation active", async () => {
  const db = new PGlite();
  try {
    await installMosaicDatabaseFixture(db);
    const [org, project, standardSite, vipSite, standard, vip] = Array.from({ length: 6 }, () => randomUUID());
    await db.query("insert into organizations values ($1)", [org]);
    await db.query("insert into sites(id,organization_id) values ($1,$3),($2,$3)", [standardSite, vipSite, org]);
    await db.query("insert into vip_projects values ($1,$2,'active')", [project, org]);
    await db.query("insert into vip_mosaic_pilots values ($1,$2,true,12,now()-interval '1 hour',now()+interval '1 hour',1)", [org, project]);
    await db.query("insert into agents(id,organization_id,site_id,status,platform,agent_token_hash) values ($1,$2,$3,'online','win32','standard')",
      [standard, org, standardSite]);
    const issue = async (site: string) => {
      const code = randomBytes(32).toString("base64url");
      await db.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values ($1,$2,$3,now()+interval '10 minutes')",
        [createHash("sha256").update(code).digest("hex"), org, site]);
      return code;
    };
    await db.exec("grant select, update on sites to authenticated");
    await db.exec("set role authenticated");
    await assert.rejects(db.query("update sites set vip_mosaic_reserved_at=now() where id=$1", [standardSite]), /service-owned/);
    await db.exec("reset role");
    const standardCode = await issue(standardSite);
    const vipCode = await issue(vipSite);
    const identity = generateInstallationIdentity();
    const endpoint = new URL(VIP_MOSAIC_PAIR_PATH, "http://127.0.0.1").href;
    const redeem = async (code: string, agentId = vip, keys = identity, tamper = false) => {
      const body = JSON.stringify({ agentId, code, publicKeyPem: keys.publicKeyPem });
      const proof = signInstallationHttpRequest({ ...keys, agentId }, "POST", endpoint, body);
      return redeemVipMosaicPairing(new Request(endpoint, { method: "POST", body: tamper ? body + " " : body,
        headers: { "x-monitoria-installation-proof": encodeInstallationProofHeader(proof) } }), async (params) => {
        const result = await db.query<{ ok: boolean }>("select public.pair_vip_mosaic_installation($1,$2,$3,$4) as ok",
          [params.p_code_hash, params.p_agent_id, params.p_key_id, params.p_public_key_pem]);
        return { data: result.rows[0]?.ok, error: null };
      });
    };

    await db.exec("set role service_role");
    assert.equal((await redeem(standardCode)).status, 403);
    assert.equal((await redeem(vipCode, vip, identity, true)).status, 401);
    await db.query("insert into agent_pairing_codes(organization_id,site_id,expires_at) values ($1,$2,now()+interval '10 minutes')", [org, vipSite]);
    assert.equal((await redeem(vipCode)).status, 403);
    await db.query("update agent_pairing_codes set revoked_at=now() where site_id=$1", [vipSite]);
    assert.equal((await redeem(vipCode)).status, 200);
    assert.equal((await redeem(vipCode)).status, 200, "same signed identity can recover lost response");
    assert.equal((await redeem(vipCode, randomUUID(), generateInstallationIdentity())).status, 403);
    // A legacy transaction that reached consumption must roll back even if
    // it has already changed a row. Codes from this site can no longer be used.
    await assert.rejects(db.transaction(async (tx) => {
      await tx.query("update agents set status='disabled' where id=$1", [vip]);
      await tx.query("update agent_pairing_codes set used_at=now() where site_id=$1", [vipSite]);
    }), /site reserved/);
    await assert.rejects(db.query(
      "insert into agent_pairing_codes(organization_id,site_id,expires_at) values ($1,$2,now()+interval '10 minutes')", [org, vipSite]), /site reserved/);
    await db.query("insert into agent_pairing_codes(organization_id,site_id,expires_at) values ($1,$2,now()+interval '10 minutes')", [org, standardSite]);

    const actual = (await db.query("select status, agent_token_hash from agents where id=$1", [standard])).rows[0];
    assert.deepEqual(actual, { status: "online", agent_token_hash: "standard" });
    assert.deepEqual((await db.query("select status, agent_token_hash from agents where id=$1", [vip])).rows[0],
      { status: "pending", agent_token_hash: null });
    await db.exec("reset role");
    assert.deepEqual((await db.query(
      "select has_function_privilege('authenticated','pair_vip_mosaic_installation(text,uuid,text,text)','execute') as exposed",
    )).rows[0], { exposed: false });
  } finally {
    await db.close();
  }
});

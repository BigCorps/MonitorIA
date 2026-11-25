import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";
import { bindMosaicVisionLedger } from "../../src/vision/vip-mosaic-ledger";
import { installMosaicDatabaseFixture } from "../../test/support/vip-mosaic-database";
import { generateInstallationIdentity } from "../../src/lib/agent-installation-proof";
import { redeemVipMosaicPairing, VIP_MOSAIC_PAIR_PATH } from "../../src/lib/vip-mosaic-pairing";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../../agent/src/v104/request-proof";
import { mosaicFixtureRpc } from "../../test/support/vip-mosaic-rpc";

export function simulatorUuid(id: string) {
  const saved = createHash("sha256").update("monitoria-vip-simulator:" + id).digest("hex").slice(0, 32);
  return [saved.slice(0, 8), saved.slice(8, 12), saved.slice(12, 16), saved.slice(16, 20), saved.slice(20)].join("-");
}

export async function openValidationLedger(input: {
  layouts: readonly MosaicWindow[];
  cameraLimit: number;
  callCap: number;
  ledgerDirectory?: string;
}) {
  const db = new PGlite(input.ledgerDirectory);
  const organizationId = randomUUID();
  const agent = randomUUID();
  const site = randomUUID();
  const project = randomUUID();
  const revisions = new Map<string, string>();
  const reserveMicrosUsd = 10_000;
  try {
    await installMosaicDatabaseFixture(db);
    const standardSite = randomUUID();
    const standard = randomUUID();
    const code = randomBytes(32).toString("base64url");
    const { publicKeyPem, privateKeyPem, keyId } = generateInstallationIdentity();
    await db.transaction(async (t) => {
      await t.query("insert into organizations values ($1)", [organizationId]);
      await t.query("insert into vip_projects values ($1,$2,'active')", [project, organizationId]);
      await t.query("insert into sites(id,organization_id) values ($1,$2),($3,$2)", [site, organizationId, standardSite]);
      await t.query("insert into agents(id,organization_id,site_id,status,platform) values ($1,$2,$3,'online','win32')",
        [standard, organizationId, standardSite]);
      await t.query(`insert into vip_mosaic_pilots values ($1,$2,true,$3,now()-interval '1 minute',
        now()+interval '1 hour',$4)`, [organizationId, project, input.cameraLimit, input.callCap * reserveMicrosUsd / 1_000_000]);
      // The signed enrollment is applied with the same SQL as the private API.
      await t.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values ($1,$2,$3,now()+interval '10 minutes')",
        [createHash("sha256").update(code).digest("hex"), organizationId, site]);
    });

    await db.exec("set role service_role");
    const endpoint = new URL(VIP_MOSAIC_PAIR_PATH, "http://127.0.0.1").href;
    const body = JSON.stringify({ code, agentId: agent, publicKeyPem });
    const proof = signInstallationHttpRequest({ agentId: agent, privateKeyPem, keyId }, "POST", endpoint, body);
    const pair = await redeemVipMosaicPairing(new Request(endpoint, { method: "POST", body, headers: {
      "x-monitoria-installation-proof": encodeInstallationProofHeader(proof),
    } }), async (params) => {
      const result = await db.query<{ paired: boolean }>("select public.pair_vip_mosaic_installation($1,$2,$3,$4) as paired",
        [params.p_code_hash, params.p_agent_id, params.p_key_id, params.p_public_key_pem]);
      return { data: result.rows[0]?.paired, error: null };
    });
    if (pair.status !== 200) throw new Error("mosaic_fixture_pairing_failed");
    const currentStandard = (await db.query<{ status: string }>("select status from agents where id=$1", [standard])).rows[0]?.status;
    if (currentStandard !== "online") throw new Error("mosaic_fixture_standard_agent_changed");
    await db.transaction(async (t) => {
      for (const layout of input.layouts) {
        const group = simulatorUuid(layout.groupId);
        const revision = randomUUID();
        revisions.set(group, revision);
        await t.query("insert into vip_mosaic_groups values ($1,$2,$3,$4,true)", [group, organizationId, agent, revision]);
        for (const [index, { cameraId }] of layout.tiles.entries()) {
          const camera = simulatorUuid(cameraId);
          await t.query("insert into cameras values ($1,$2,$3,'active')", [camera, organizationId, site]);
          await t.query("insert into agent_cameras values ($1,$2,true)", [agent, camera]);
          await t.query("insert into vip_project_cameras values ($1,$2,$3,'active')", [project, organizationId, camera]);
          await t.query("insert into camera_entitlements values ($1,$2,true,'intensive','vip_contract',null)", [camera, organizationId]);
          await t.query("insert into vip_mosaic_tiles values ($1,$2,$3,$4)", [organizationId, group, camera, index + 1]);
        }
      }
    });
    return {
      organizationId,
      bind: (groupId: string) => {
        const revision = revisions.get(groupId);
        if (!revision) throw new Error("mosaic_fixture_group_missing");
        return bindMosaicVisionLedger(mosaicFixtureRpc(db),
          { organizationId, groupId, installationId: agent, revision, reserveMicrosUsd });
      },
      overview: async () => (await db.query<{ calls_recorded: number; held_usd: string; unknown_cost_calls: number }>(
        "select calls_recorded, held_usd, unknown_cost_calls from public.vip_mosaic_pilot_overview where organization_id=$1", [organizationId])).rows[0],
      close: () => db.close(),
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}

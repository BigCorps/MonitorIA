import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";
import { bindMosaicVisionLedger } from "../../src/vision/vip-mosaic-ledger";
import { installMosaicDatabaseFixture } from "../../test/support/vip-mosaic-database";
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
    await db.transaction(async (t) => {
      await t.query("insert into organizations values ($1)", [organizationId]);
      await t.query("insert into vip_projects values ($1,$2,'active')", [project, organizationId]);
      await t.query("insert into agents values ($1,$2,$3,'online')", [agent, organizationId, site]);
      await t.query(`insert into vip_mosaic_pilots values ($1,$2,true,$3,now()-interval '1 minute',
        now()+interval '1 hour',$4)`, [organizationId, project, input.cameraLimit, input.callCap * reserveMicrosUsd / 1_000_000]);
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
    await db.exec("set role service_role");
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

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence";
import { runVipMosaicOperationalDelivery } from "../src/lib/vip-mosaic-operational-delivery";
import { installMosaicDatabaseFixture } from "./support/vip-mosaic-database";
import { installMosaicPublicationFixture } from "./support/vip-mosaic-publication-db";

const analyzed = {
  schemaVersion: "1.5", headline: "Abertura no quadro", primaryEventType: "scene_change", summary: "Cena de teste",
  observations: [], people: [], vehicles: [], objects: [], stateObservations: [], sessionSignals: [],
  entityRelations: [], sceneComplexity: EmptySceneComplexity, zoneIds: [], tags: [], confidence: 1,
  requiresReview: false, reviewReasons: [],
};

test("the operational queue survives failures and preserves event order per camera", async () => {
  const db = new PGlite();
  try {
    await installMosaicDatabaseFixture(db);
    await installMosaicPublicationFixture(db);
    // Stand in for the canonical function's non-idempotent observation
    // increment while exercising the production checkpoint transaction.
    await db.exec(`
      create table public.fixture_effect_count(event_id uuid primary key,total integer not null);
      grant select,insert,update on public.fixture_effect_count to service_role;
      create function public.process_event_continuity_v1(p_event uuid) returns jsonb
      language plpgsql as $$
      begin
        insert into public.fixture_effect_count values(p_event,1)
          on conflict(event_id) do update set total=fixture_effect_count.total+1;
        return jsonb_build_object('enabled',true);
      end $$;
    `);
    const [org, site, agent, project, group, revision, first, next, other, camera, otherCamera] =
      Array.from({ length: 11 }, () => randomUUID());
    await db.query("insert into organizations values ($1)", [org]);
    await db.query("insert into sites(id,organization_id) values ($1,$2)", [site, org]);
    await db.query("insert into agents(id,organization_id,site_id,status) values ($1,$2,$3,'online')", [agent, org, site]);
    await db.query("insert into agent_installation_keys values ($1,repeat('a',64),'fixture-key')", [agent]);
    await db.query("insert into vip_projects values ($1,$2,'active')", [project, org]);
    await db.query("insert into vip_mosaic_pilots values ($1,$2,true,12,now()-interval '1 hour',now()+interval '1 hour',1)", [org, project]);
    await db.query("insert into vip_mosaic_groups values ($1,$2,$3,$4,true)", [group, org, agent, revision]);
    await db.query(`insert into cameras(id,organization_id,site_id,status,short_memory_enabled,vehicle_memory_enabled)
      values ($1,$3,$4,'active',true,true),($2,$3,$4,'active',true,false)`, [camera, otherCamera, org, site]);
    await db.query(`insert into camera_entitlements values
      ($1,$3,true,'intensive','vip_contract',null),($2,$3,true,'intensive','vip_contract',null)`, [camera, otherCamera, org]);

    const byEvent = new Map([[first, camera], [next, camera], [other, otherCamera]]);
    for (const [index, [eventId, cameraId]] of [...byEvent].entries()) {
      const batchId = randomUUID();
      await db.query(`insert into events(id,organization_id,site_id,camera_id,started_at,ended_at,analyzed_payload,expires_at)
        values ($1,$2,$3,$4,now()-interval '1 minute'+make_interval(secs=>$5),now(),$6,now()+interval '1 day')`,
        [eventId, org, site, cameraId, index, JSON.stringify(analyzed)]);
      await db.query(`insert into vip_mosaic_submissions(id,organization_id,agent_id,group_id,revision,key_id,request_sha256)
        values ($1,$2,$3,$4,$5,repeat('a',64),repeat('b',64))`, [batchId, org, agent, group, revision]);
      await db.query(`insert into vip_mosaic_submission_events(organization_id,event_id,submission_id,camera_id,started_at,ended_at)
        values ($1,$2,$3,$4,now()-interval '1 minute',now())`, [org, eventId, batchId, cameraId]);
      await db.query(`update vip_mosaic_submission_events set published_event_id=$1 where event_id=$1`, [eventId]);
    }

    await db.exec("set role authenticated");
    await assert.rejects(db.query("select * from public.claim_vip_mosaic_operational_delivery(4)"), /permission denied/);
    await db.exec("reset role; set role service_role");
    const rpc = {
      async rpc(name: string, args?: Record<string, unknown>) {
        if (name === "claim_vip_mosaic_operational_delivery") {
          return { data: (await db.query("select * from claim_vip_mosaic_operational_delivery($1)", [args?.p_limit])).rows, error: null };
        }
        if (name !== "finish_vip_mosaic_operational_delivery") throw new Error("unexpected operation");
        return { data: (await db.query<{ ok: boolean }>("select finish_vip_mosaic_operational_delivery($1,$2,$3) as ok",
          [args?.p_event_id, args?.p_lease, args?.p_success])).rows[0]?.ok, error: null };
      },
    };
    const people: string[] = [];
    const vehicles: string[] = [];
    let recover = false;
    const apply = (eventId: string, lease: string) => db.query(
      "select apply_vip_mosaic_operational_effect($1,$2,'process_event_continuity_v1')", [eventId,lease]);
    const effects = {
      async people({ eventId, lease }: { eventId: string; lease: string }) {
        people.push(eventId);
        await apply(eventId, lease);
        if (eventId === first && !recover) throw new Error("response lost after the effect");
        return true;
      },
      async vehicles({ eventId }: { eventId: string }) { vehicles.push(eventId); return true; },
    };

    assert.deepEqual(await runVipMosaicOperationalDelivery(rpc, effects), { completed: 1, deferred: 1 });
    assert.deepEqual(new Set(people), new Set([first, other]));
    assert.deepEqual(vehicles, []);
    assert.deepEqual(await runVipMosaicOperationalDelivery(rpc, effects), { completed: 0, deferred: 0 });
    await db.query("update vip_mosaic_operational_delivery set ready_at=now() where event_id=$1", [first]);
    recover = true;
    assert.deepEqual(await runVipMosaicOperationalDelivery(rpc, effects), { completed: 1, deferred: 0 });
    const abandoned = await db.query<{ event_id: string; lease: string }>("select event_id,lease from claim_vip_mosaic_operational_delivery(4)");
    assert.equal(abandoned.rows[0]?.event_id, next);
    await db.query("update vip_mosaic_pilots set enabled=false where organization_id=$1", [org]);
    await assert.rejects(apply(next, abandoned.rows[0]!.lease), /vip_mosaic_effect_unauthorized/);
    await db.query("update vip_mosaic_pilots set enabled=true where organization_id=$1", [org]);
    await apply(next, abandoned.rows[0]!.lease);
    await db.query("update vip_mosaic_operational_delivery set lease_until=now()-interval '1 second' where event_id=$1", [next]);
    assert.equal((await rpc.rpc("finish_vip_mosaic_operational_delivery", {
      p_event_id: next, p_lease: abandoned.rows[0]?.lease, p_success: true,
    })).data, false);
    assert.deepEqual(await runVipMosaicOperationalDelivery(rpc, effects), { completed: 1, deferred: 0 });
    assert.deepEqual(vehicles, [first, next]);
    assert.deepEqual((await db.query("select total from fixture_effect_count order by total")).rows,
      [{ total: 1 }, { total: 1 }, { total: 1 }]);
    assert.deepEqual(await runVipMosaicOperationalDelivery(rpc, effects), { completed: 0, deferred: 0 });
  } finally {
    await db.close();
  }
});

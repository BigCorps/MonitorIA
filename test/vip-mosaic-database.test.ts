import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const uuid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

test("reserves one scoped provider call, keeps an unknown charge held, and records a receipt once", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create table organizations(id uuid primary key);
      create table vip_projects(id uuid primary key, organization_id uuid references organizations, status text);
      create table agents(id uuid primary key, organization_id uuid references organizations, site_id uuid, status text);
      create table cameras(id uuid primary key, organization_id uuid references organizations, site_id uuid, status text);
      create table agent_cameras(agent_id uuid references agents, camera_id uuid references cameras, enabled boolean, primary key(agent_id,camera_id));
      create table vip_project_cameras(project_id uuid references vip_projects, organization_id uuid references organizations,
        camera_id uuid references cameras, status text, primary key(project_id,camera_id));
      create table trial_runs(id uuid primary key, organization_id uuid references organizations, vip_project_id uuid references vip_projects,
        status text, capture_started_at timestamptz, capture_ends_at timestamptz);
      create table trial_run_cameras(trial_run_id uuid references trial_runs, camera_id uuid references cameras,
        organization_id uuid references organizations, status text);
      create table camera_entitlements(camera_id uuid references cameras, organization_id uuid references organizations,
        monitoring_allowed boolean, plan_code text, access_source text, trial_run_id uuid references trial_runs);
      create table usage_events(id bigint generated always as identity primary key, organization_id uuid references organizations,
        provider text, model text, input_tokens integer, cached_input_tokens integer, output_tokens integer,
        reasoning_tokens integer, estimated_cost_usd numeric, analysis_plan_code text, metadata jsonb);
      grant select, insert, update, delete on all tables in schema public to service_role;
    `);
    const migration = await readFile(new URL("../supabase/migrations/20261125193000_vip_mosaic_pilot.sql", import.meta.url), "utf8");
    await db.exec(migration);

    const [org, otherOrg, project, localSite, remoteSite, agent, camera, foreignCamera, group, revision, first, second, third] =
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(uuid);
    await db.query("insert into organizations values ($1), ($2)", [org, otherOrg]);
    await db.query("insert into vip_projects values ($1,$2,'trial_running')", [project, org]);
    await db.query("insert into agents values ($1,$2,$3,'online')", [agent, org, localSite]);
    await db.query("insert into cameras values ($1,$2,$3,'active'),($4,$5,$6,'active')", [camera, org, localSite, foreignCamera, otherOrg, remoteSite]);
    await db.query("insert into agent_cameras values ($1,$2,true),($1,$3,true)", [agent, camera, foreignCamera]);
    const trial = uuid(20);
    await db.query("insert into trial_runs values ($1,$2,$3,'running',now()-interval '1 hour',now()+interval '1 hour')", [trial, org, project]);
    await db.query("insert into trial_run_cameras values ($1,$2,$3,'active')", [trial, camera, org]);
    await db.query("insert into camera_entitlements values ($1,$2,true,'intensive','trial',$5),($3,$4,true,'intensive','vip_contract',null)", [camera, org, foreignCamera, otherOrg, trial]);
    await db.query("insert into vip_mosaic_pilots(organization_id,project_id,camera_limit,starts_at,ends_at,budget_usd) values ($1,$2,12,now()-interval '1 hour',now()+interval '1 hour',1)", [org, project]);
    await db.query("insert into vip_mosaic_groups values ($1,$2,$3,$4,true)", [group, org, agent, revision]);
    await db.query("insert into vip_mosaic_tiles values ($1,$2,$3,1),($1,$2,$4,2)", [org, group, camera, foreignCamera]);

    const reserve = async (id: string, cameraIds: string[], amount: number, rev = revision) =>
      (await db.query<{ granted: boolean }>("select reserve_vip_mosaic_batch($1,$2,$3,$4,$5,$6,$7) as granted", [id, org, group, agent, rev, cameraIds, amount])).rows[0]!.granted;
    assert.equal(await reserve(first!, [camera!], 0.4), false, "pilot defaults to disabled");
    await db.query("update vip_mosaic_pilots set enabled=true where organization_id=$1", [org]);

    await db.exec("set role service_role");
    assert.equal(await reserve(first!, [foreignCamera!], 0.4), false);
    assert.equal(await reserve(first!, [camera!, camera!], 0.4), false);
    assert.equal(await reserve(first!, [camera!], 0.4, uuid(99)), false);
    assert.equal(await reserve(first!, [camera!], 0.4), true);
    assert.equal(await reserve(first!, [camera!], 0.4), false);

    const record = async (id: string, response: string, actual: number | null) =>
      (await db.query<{ receipt: number }>(
        "select record_vip_mosaic_receipt($1,$2,'fixture','fixture',$3,30,2,10,5,100,$4) as receipt",
        [id, org, response, actual],
      )).rows[0]!.receipt;
    const id = await record(first!, "response-1", null);
    assert.equal(await record(first!, "response-1", null), id);
    assert.equal(await reserve(second!, [camera!], 0.7), false);
    assert.equal(await reserve(second!, [camera!], 0.3), true);
    await assert.rejects(record(second!, "response-1", 0.2));
    assert.notEqual(await record(second!, "response-2", 0.2), id);
    await db.query("update trial_run_cameras set status='removed' where camera_id=$1", [camera]);
    assert.equal(await reserve(third!, [camera!], 0.4), false);
    await db.query("update camera_entitlements set access_source='vip_contract',trial_run_id=null where camera_id=$1", [camera]);
    assert.equal(await reserve(third!, [camera!], 0.4), false);
    await db.query("update vip_projects set status='active' where id=$1", [project]);
    await db.query("insert into vip_project_cameras values ($1,$2,$3,'active')", [project, org, camera]);
    assert.equal(await reserve(third!, [camera!], 0.4), true);

    const usage = (await db.query<{ estimated_cost_usd: string | null; metadata: { camera_ids: string[] } }>(
      "select estimated_cost_usd,metadata from usage_events order by id",
    )).rows;
    assert.equal(usage.length, 2);
    assert.equal(usage[0]!.estimated_cost_usd, null);
    assert.deepEqual(usage[0]!.metadata.camera_ids, [camera]);
    assert.equal(Number(usage[1]!.estimated_cost_usd), 0.2);
    const overview = (await db.query<{ measured_usd: string; held_usd: string; unknown_cost_calls: number; calls_recorded: number }>(
      "select * from vip_mosaic_pilot_overview where organization_id=$1", [org],
    )).rows[0]!;
    assert.equal(Number(overview.measured_usd), 0.2);
    assert.equal(Number(overview.held_usd), 0.8);
    assert.equal(Number(overview.calls_recorded), 2);
    assert.equal(Number(overview.unknown_cost_calls), 1);
    await db.exec("reset role");
    const permissions = await db.query<{ read: boolean; execute: boolean }>(
      "select has_table_privilege('authenticated','vip_mosaic_batches','SELECT') as read, has_function_privilege('anon','reserve_vip_mosaic_batch(uuid,uuid,uuid,uuid,uuid,uuid[],numeric)','EXECUTE') as execute",
    );
    assert.deepEqual(permissions.rows[0], { read: false, execute: false });
  } finally {
    await db.close();
  }
});

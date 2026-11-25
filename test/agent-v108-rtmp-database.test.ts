import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { CAMERA_ANALYSIS_PLANS } from "../src/lib/analysis-plans";

test("local RTMP reservation is atomic, scoped and idempotent", async () => {
  const db = new PGlite();
  const agent = "00000000-0000-0000-0000-000000000001";
  const other = "00000000-0000-0000-0000-000000000002";
  const user = "00000000-0000-0000-0000-000000000003";
  const setup = "00000000-0000-0000-0000-000000000004";
  const organization = "00000000-0000-0000-0000-000000000005";
  const site = "00000000-0000-0000-0000-000000000006";
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key);
      create table agents(id uuid primary key, organization_id uuid, site_id uuid, status text);
      create table cameras(id uuid primary key, organization_id uuid, site_id uuid, name text,
        description text,status text,pairing_status text,paired_at timestamptz,analysis_plan_code text,
        monitoring_goals jsonb,monitoring_schedule jsonb,capture_interval_seconds integer,
        consolidation_interval_seconds integer,motion_start_threshold numeric,motion_continue_threshold numeric,
        event_close_after_seconds integer,motion_start_consecutive_frames integer,motion_end_consecutive_frames integer,
        motion_cooldown_seconds integer,motion_adaptive_enabled boolean,motion_overlay_mask text);
      create table agent_cameras(agent_id uuid references agents, camera_id uuid references cameras, enabled boolean,
        primary key(agent_id, camera_id));
    `);
    const sql = await readFile(new URL("../supabase/migrations/20261125142947_agent_rtmp_setup_v108_pilot.sql", import.meta.url), "utf8");
    await db.exec(sql);
    await db.query("insert into auth.users values ($1)", [user]);
    await db.query("insert into agents values ($1,$3,$4,'online'),($2,$3,$4,'online')", [agent, other, organization, site]);
    await db.query("insert into agent_rtmp_setups (id,agent_id,created_by,state) values ($1,$2,$3,'ready')", [setup, agent, user]);
    const reserve = async (owner: string) => (await db.query<{ camera: string | null }>(
      "select reserve_rtmp_camera($1,$2,$3) as camera", [setup, owner, CAMERA_ANALYSIS_PLANS.basic],
    )).rows[0]!.camera;
    assert.equal(await reserve(agent), null);
    await db.query("update agent_rtmp_setups set state='confirm' where id=$1", [setup]);
    assert.equal(await reserve(other), null);
    assert.equal(await reserve(agent), setup);
    assert.equal(await reserve(agent), setup);
    const links = await db.query("select agent_id,camera_id from agent_cameras");
    assert.deepEqual(links.rows, [{ agent_id: agent, camera_id: setup }]);
    assert.equal((await db.query<{ allowed: boolean }>("select has_table_privilege('authenticated','agent_rtmp_setups','SELECT') as allowed")).rows[0]!.allowed, false);
    assert.equal((await db.query<{ allowed: boolean }>("select has_function_privilege('anon','reserve_rtmp_camera(uuid,uuid,jsonb)','EXECUTE') as allowed")).rows[0]!.allowed, false);
  } finally { await db.close(); }
});

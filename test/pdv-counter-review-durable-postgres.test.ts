import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const id = (value: number) => "00000000-0000-4000-8000-" + String(value).padStart(12, "0");
const hash = "a".repeat(64);
const migrations = [
  "20261129213734_pdv_counter_independent_review_canary.sql",
  "20261208205316_pdv_counter_review_explicit_inconclusive_canary_opt_in.sql",
  "20261209184329_pdv_counter_review_retain_verified_approval.sql",
];

test("a verified second-count approval outlives media retention without approving another organization", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create table organizations(id uuid primary key);
      create table pdv_sale_clips(id uuid primary key, organization_id uuid, camera_id uuid, agent_id uuid,
        zone_id uuid, terminal_id text, sale_id text, local_module_id uuid, status text, analysis_state text,
        visual_submitted boolean, expires_at timestamptz, requested_start_at timestamptz, content_sha256 text);
      create table pdv_temporal_gates(organization_id uuid, enabled boolean);
      create table pdv_temporal_sessions(organization_id uuid, session_id uuid, camera_id uuid,
        digest text, state text, expires_at timestamptz);
      create table agent_pdv_modules(id uuid, organization_id uuid, agent_id uuid, provider text, enabled boolean, paused boolean);
      create table agent_pdv_terminals(module_id uuid, terminal_id text, camera_id uuid, zone_id uuid);
      create table agent_pdv_receipts(module_id uuid, sale_id text, terminal_id text, receipt jsonb);
    `);
    for (const filename of migrations.slice(0, 2))
      await db.exec(readFileSync("supabase/migrations/" + filename, "utf8"));
    for (const i of [1, 2]) {
      await db.query("insert into organizations values($1)", [id(i)]);
      await db.query("insert into pdv_temporal_gates values($1,true)", [id(i)]);
      for (const clip of [10 + i, 20 + i]) {
        await db.query(`insert into pdv_sale_clips values($1,$2,$3,$4,$5,'terminal','sale',null,
          'ready','analyzed',true,now()+interval '1 day',now()-interval '1 hour',$6)`,
          [id(clip), id(i), id(100+i), id(200+i), id(300+i), hash]);
        await db.query(`insert into pdv_temporal_sessions values($1,$2,$3,$4,'done',now()+interval '1 hour')`,
          [id(i), id(clip), id(100+i), hash]);
      }
      await db.query(`insert into pdv_counter_review_controls(organization_id,test_clip_id,test_previous_zone_hash,auto_enabled_at)
        values($1,$2,$3,now()-interval '1 day')`, [id(i), id(10+i), hash]);
      await db.query(`insert into pdv_counter_review_runs(clip_id,organization_id,is_test,state,source_digest,source_video_sha256,published_at)
        values($1,$2,true,'done',$3,$3,now())`, [id(10+i), id(i), hash]);
    }
    await db.exec(readFileSync("supabase/migrations/" + migrations[2], "utf8"));
    await assert.rejects(db.query("update pdv_counter_review_controls set verified_review_at=now() where organization_id=$1",[id(1)]));
    await db.query(`update pdv_counter_review_controls c set verified_review_clip_id=r.clip_id,
      verified_review_video_sha256=r.source_video_sha256,verified_review_at=r.published_at
      from pdv_counter_review_runs r where c.organization_id=$1 and r.clip_id=c.test_clip_id`, [id(1)]);
    await db.query("delete from pdv_sale_clips where id in ($1,$2)", [id(11),id(12)]);
    const controls = await db.query("select test_clip_id,verified_review_clip_id from pdv_counter_review_controls order by organization_id");
    assert.deepEqual(controls.rows, [{test_clip_id:null,verified_review_clip_id:id(11)},{test_clip_id:null,verified_review_clip_id:null}]);
    const verified = await db.query("select clip_id,is_test from claim_pdv_counter_review($1)", [id(1)]);
    assert.deepEqual(verified.rows, [{clip_id:id(21),is_test:false}]);
    assert.equal((await db.query("select clip_id from claim_pdv_counter_review($1)", [id(2)])).rows.length,0);
  } finally {
    await db.close();
  }
});

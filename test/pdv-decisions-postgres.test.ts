import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
test("one private, live, budgeted decision across review paths", async () => {
  const db = new PGlite();
  const id = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
  const org = id(1),
    camera = id(2),
    agent = id(3),
    clip = id(4),
    module = id(5);
  try {
    await db.exec(`
 create schema private;create role service_role bypassrls;create role anon;create role authenticated;
 grant usage on schema private to service_role;
 create table cameras(id uuid,organization_id uuid,site_id uuid,pairing_status text,allowed boolean);
 create table agents(id uuid,organization_id uuid,site_id uuid,status text);
 create table agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
 create table pdv_sale_clips(id uuid,organization_id uuid,camera_id uuid,agent_id uuid,local_module_id uuid,content_sha256 text,status text,
 part_index int,part_count int,expires_at timestamptz,requested_start_at timestamptz,requested_end_at timestamptz,estimated_start boolean,
 ready_at timestamptz,branch_code text,terminal_id text,sale_id text);
 create table pdv_local_inference_workers(agent_id uuid,camera_id uuid,organization_id uuid,enabled boolean,v4_enabled boolean,luna_enabled boolean,luna_review_percent int,v4_started_at timestamptz);
 create table pdv_local_luna_reviews(clip_id uuid,organization_id uuid,agent_id uuid,video_sha256 text,engine_revision text,status text,expires_at timestamptz);
 create table pdv_v4_multipart_results(anchor_id uuid,organization_id uuid,camera_id uuid,agent_id uuid,status text,lease_until timestamptz);
 create table agent_pdv_modules(id uuid,organization_id uuid,agent_id uuid,enabled boolean,paused boolean,activated_at timestamptz);
 create table pdv_counter_review_runs(clip_id uuid,organization_id uuid,state text,is_test boolean,source_video_sha256 text);
 create function resolve_camera_entitlement(uuid) returns table(camera_id uuid,organization_id uuid,monitoring_allowed boolean,clip_enabled boolean,
 plan_code text,access_source text,capture_ends_at timestamptz) language sql as
 $$select id,organization_id,allowed,true,'intensive'::text,'subscription'::text,null::timestamptz from public.cameras where id=$1$$;
 grant select on all tables in schema public to service_role;
 insert into cameras values('${camera}','${org}','${org}','paired',true);
 insert into agents values('${agent}','${org}','${org}','active');
 insert into agent_cameras values('${agent}','${camera}',true);
 insert into pdv_sale_clips values('${clip}','${org}','${camera}','${agent}',null,'hash','ready',0,1,now()+interval '1 day',
 now()-interval '2 minutes',now()-interval '1 minute',false,now(),'1','POS','sale');
 insert into pdv_local_inference_workers values('${agent}','${camera}','${org}',true,true,true,100,now()-interval '1 day');
 insert into pdv_local_luna_reviews values('${clip}','${org}','${agent}','hash','hybrid-v4','running',now()+interval '5 minutes');
 `);
    await db.exec(readFileSync("supabase/migrations/20261221194000_pdv_decisions_v1.sql", "utf8"));
    const reserve = async (flow = "v4", run: string | null = null, covered = true) =>
      (
        await db.query<{ r: { id: string; denied?: boolean } | null }>(
          "select reserve_pdv_decision_v1($1,$2,$3,'hash',$4,$5,$6) r",
          [org, camera, clip, flow, covered, run],
        )
      ).rows[0]!.r;
    assert.equal(await reserve(), null);
    await db.exec("update pdv_sale_clips set status='expired'");
    assert.equal(await reserve(), null, "missing scope cannot deny the original flow");
    await db.exec("update pdv_sale_clips set status='ready'");
    await db.exec(`insert into private.pdv_decision_pilots(organization_id,camera_id,branch_code,terminal_id,flows,starts_at,ends_at,max_calls,rates,mode)
 values('${org}','${camera}','1','POS','{v4,overdue}',now()-interval '1 hour',now()+interval '1 hour',1,'{"input":0.10,"cached":0.01,"write":0.125,"output":0}','route');`);
    const set = (value: string) => db.exec("update private.pdv_decision_pilots set " + value);
    await assert.rejects(set("ends_at=starts_at+interval '25 hours'"));
    await assert.rejects(set("rates=jsonb_set(rates,'{input}','0')"));
    await assert.rejects(set("rates=jsonb_set(rates,'{output}','-1')"));
    await set("enabled=true");
    assert.equal(await reserve(), null);
    await set("privacy_verified=true,account_verified=true");
    assert.equal(await reserve(), null, "no global budget");
    await db.exec(`insert into private.pdv_decision_budget(starts_at,ends_at,max_calls,max_usd,attempt_usd)
      values(now()-interval '1 hour',now()+interval '1 hour',1,0.50,0.49)`);
    await db.exec("update cameras set allowed=false");
    assert.equal(await reserve(), null, "insufficient budget cannot deny the original flow");
    await db.exec("update private.pdv_decision_budget set attempt_usd=0.5");
    assert.equal(await reserve("v4", null, false), null);
    await db.exec("update cameras set allowed=false");
    await set("privacy_verified=false");
    assert.equal(await reserve(), null);
    await set("privacy_verified=true,ends_at=now()-interval '1 second'");
    assert.equal(await reserve(), null);
    await set("ends_at=now()+interval '1 hour'");
    await set("starts_at=now()");
    assert.equal(await reserve(), null);
    await set("starts_at=now()-interval '1 hour',terminal_id='other'");
    assert.equal(await reserve(), null);
    await set("terminal_id='POS'");
    await db.exec("update cameras set allowed=false");
    assert.ok((await reserve())?.denied);
    await db.exec("update cameras set allowed=true;update pdv_sale_clips set estimated_start=true");
    assert.equal(await reserve(), null);
    await db.exec("update pdv_sale_clips set estimated_start=false;set role service_role");
    const permits = (await Promise.all([reserve(), reserve("overdue")])).filter(Boolean);
    assert.equal(permits.length, 1);
    const run = permits[0]!.id;
    assert.equal((await reserve("v4", run))?.id, run);
    await assert.rejects(set("enabled=false"));
    await assert.rejects(db.exec("update private.pdv_decision_budget set max_usd=500"));
    await db.exec("reset role");
    await set("enabled=false");
    assert.equal(await reserve("v4", run), null);
    await db.exec("update cameras set allowed=false");
    assert.ok((await reserve("v4", run))?.denied, "a fiscal revocation survives pilot shutdown");
    await db.exec("update cameras set allowed=true");
    await set("enabled=true,max_calls=2");
    await db.exec("update private.pdv_decision_budget set max_calls=2,max_usd=1");
    assert.equal(await reserve("overdue"), null);
    await set("max_calls=1");
    await db.exec("delete from pdv_decision_runs");
    assert.equal(await reserve(), null);
    await db.exec(`insert into private.pdv_decision_pilots(organization_id,camera_id,module_id,branch_code,terminal_id,flows,
      starts_at,ends_at,max_calls,rates,mode,enabled,privacy_verified,account_verified)
      select organization_id,camera_id,'${module}',branch_code,terminal_id,'{counter,context,joint}',
      starts_at,ends_at,2,rates,mode,true,true,true from private.pdv_decision_pilots`);
    await db.exec(`update pdv_sale_clips set local_module_id='${module}';
 insert into agent_pdv_modules values('${module}','${org}','${agent}',true,true,now()-interval '1 day');
 insert into pdv_counter_review_runs values('${clip}','${org}','running',false,'hash');`);
    assert.ok((await reserve("counter"))?.denied);
    await db.exec("update agent_pdv_modules set paused=false");
    await db.exec("update private.pdv_decision_budget set max_calls=1");
    assert.equal(await reserve("counter"), null, "different scope shares global call ceiling");
    await db.exec("update private.pdv_decision_budget set max_calls=3,max_usd=0.99");
    assert.equal(await reserve("counter"), null, "money ceiling independent of attempts");
    await db.exec("update private.pdv_decision_budget set max_usd=1");
    assert.ok((await reserve("counter"))?.id);
    assert.deepEqual(
      (await db.query("select used,reserved_usd::float8 as usd from private.pdv_decision_budget")).rows,
      [{ used: 2, usd: 1 }],
    );
    await set("max_calls=2");
    assert.equal(await reserve("context"), null);
    await db.exec("set role authenticated");
    await assert.rejects(reserve());
    await assert.rejects(db.exec("select * from pdv_decision_runs"));
  } finally {
    await db.close();
  }
});

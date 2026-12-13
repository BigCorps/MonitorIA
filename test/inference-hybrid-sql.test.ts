import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("authenticated pilot admission owns dispatch and appends a single revision", async () => {
  const db = new PGlite();
  const ids = {
    org: "702c5a88-92d7-4c99-89be-6db4df5e4611", camera: "39a34144-ea56-4601-8488-4d9bf5a08c22",
    agent: "33cbd112-2040-4c2a-a781-ba3d30e20f2f", event: "8e53cff0-93cc-4c91-bf84-69f4d9cf4222",
    intake: "889cb123-d131-4b56-b782-1ac3ed0cef56", job: "e3d28cc5-e360-4212-bdf5-56a9111d2088",
  };
  const digest = "a".repeat(64);
  const lab = "docs/operations/monitoria-2/lab/";
  const legacy = await readFile("supabase/migrations/20260823150000_monitoria_102_release_candidate.sql","utf8");
  const claim = legacy.slice(legacy.indexOf("create or replace function public.claim_monitoria_event_ingestion("),
    legacy.indexOf("revoke all on function public.claim_monitoria_event_ingestion("));
  const query = async <T>(sql: string, bindings: unknown[] = []) => (await db.query<{result:T}>(sql,bindings)).rows[0]?.result;
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema private;
      create function private.require_monitoria_service_role() returns void language sql as 'select null::void';
      create table event_ingestions(
        id uuid primary key,analysis_job_id uuid,organization_id uuid,source_agent_id uuid,camera_id uuid,
        agent_event_id uuid,started_at timestamptz, expected_frame_count integer,status text,
        evidence_ready_at timestamptz,updated_at timestamptz,next_retry_at timestamptz,
        processing_lease_token uuid,processing_lease_expires_at timestamptz,processing_started_at timestamptz,
        processing_heartbeat_at timestamptz,attempt_count integer default 0,last_error text,
        constraint event_ingestions_status_check check(status in ('queued','receiving','processing','completed','retry','failed_terminal')));
      create table event_ingestion_frames(ingestion_id uuid,byte_size integer);
      create table agents(id uuid,status text);
      create table cameras(id uuid,organization_id uuid,status text);
      create table agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
      create table analysis_jobs(id uuid primary key,organization_id uuid,camera_id uuid,agent_event_id uuid,
        ingestion_id uuid,status text default 'queued',last_error text,processing_started_at timestamptz,processing_heartbeat_at timestamptz,updated_at timestamptz);
      create table usage_events(organization_id uuid,analysis_job_id uuid,provider text);
      grant select,update on event_ingestions,analysis_jobs to service_role;
      grant select on event_ingestion_frames,cameras,agents,agent_cameras,usage_events to service_role;
      ${claim}
    `);
    await db.exec(await readFile(lab+"inference-luna-handoff.sql","utf8"));
    await db.exec(await readFile(lab+"inference-hybrid-pilot.sql","utf8"));
    await db.query("insert into inference_hybrid.stations values ('qa',$1,$2,array[$3::uuid],$4,true,false,now()-interval '2 minutes',now()+interval '1 hour','legacy_jpegs')",
      [ids.org,ids.agent,ids.camera,digest]);
    await db.query("insert into cameras values ($1,$2,'online')",[ids.camera,ids.org]);
    await db.query("insert into agent_cameras values ($1,$2,true)",[ids.agent,ids.camera]);
    await db.query("insert into agents values ($1,'online')",[ids.agent]);
    await db.query("insert into event_ingestions (id,analysis_job_id,organization_id,camera_id,agent_event_id,source_agent_id,started_at,expected_frame_count,status) values ($1,$2,$3,$4,$5,$6,now(),1,'receiving')",
      [ids.intake,ids.job,ids.org,ids.camera,ids.event,ids.agent]);
    await db.query("insert into event_ingestion_frames values ($1,10000)",[ids.intake]);
    await db.query("insert into analysis_jobs (id,organization_id,camera_id,agent_event_id,ingestion_id) values ($1,$2,$3,$4,$5)",
      [ids.job,ids.org,ids.camera,ids.event,ids.intake]);

    await db.exec("set role authenticated");
    await assert.rejects(()=>query("select public.inference_hybrid_claim($1) as result",[digest]), /permission denied/);
    await db.exec("set role service_role");
    assert.equal(await query("select public.inference_hybrid_admit($1) as result",[ids.intake]),true);
    assert.equal(await query("select public.inference_hybrid_claim($1) as result",["b".repeat(64)]),null);
    await assert.rejects(()=>db.query("update public.analysis_jobs set status='processing' where id=$1",[ids.job]),
      /inference_hybrid_owns_provider/);
    assert.equal((await db.query("select * from public.claim_monitoria_event_ingestion($1,420)",[ids.intake])).rows.length,0);
    const first = await query<{lease:string}>("select public.inference_hybrid_claim($1) as result",[digest]);
    assert.match(first?.lease ?? "",/^[0-9a-f-]{36}$/);
    assert.equal((await query<{lease:string}>("select public.inference_hybrid_claim($1) as result",[digest]))?.lease,first?.lease);
    const body = JSON.stringify({organizationId:ids.org,cameraId:ids.camera,eventId:ids.event,eventRevision:1,
      fallbackReason:"category_unqualified",context:{firstAt:"sampled"},status:"observed"});
    const publication = "select public.inference_hybrid_publish($1,$2,$3,$4) as result";
    assert.equal(await query(publication,[digest,ids.intake,ids.event,body]),null);
    assert.deepEqual(await query(publication,[digest,ids.intake,first?.lease,body]),{accepted:true,duplicate:false});
    assert.deepEqual(await query(publication,[digest,ids.intake,first?.lease,body]),{accepted:true,duplicate:true});
    assert.equal(await query(publication,[digest,ids.intake,first?.lease,body.replace("observed","inconclusive")]),null);
    assert.equal(await query("select public.inference_hybrid_luna_authority($1,$2,1) as result",[digest,ids.intake]),null);
    assert.equal(await query("select count(*)::int as result from inference_hybrid.revisions"),1);
    assert.equal((await db.query("select * from public.claim_monitoria_event_ingestion($1,420)",[ids.intake])).rows.length,0);
    for (const bytes of [1_000_001, 900_000]) {
      await db.exec("reset role");
      const intake = randomUUID(), job = randomUUID(), event = randomUUID();
      await db.query("insert into event_ingestions (id,analysis_job_id,organization_id,camera_id,agent_event_id,source_agent_id,started_at,expected_frame_count,status) values ($1,$2,$3,$4,$5,$6,now(),1,'receiving')",
        [intake,job,ids.org,ids.camera,event,ids.agent]);
      await db.query("insert into event_ingestion_frames values ($1,$2)",[intake,bytes]);
      await db.query("insert into analysis_jobs (id,organization_id,camera_id,agent_event_id,ingestion_id) values ($1,$2,$3,$4,$5)",
        [job,ids.org,ids.camera,event,intake]);
      await db.exec("set role service_role");
      assert.equal(await query("select public.inference_hybrid_admit($1) as result",[intake]),true);
      if (bytes<=1_000_000) {
        await db.exec("reset role");
        await db.query("update inference_hybrid.jobs set deadline_at=now()-interval '1 second' where ingestion_id=$1",[intake]);
        await db.exec("update inference_hybrid.stations set enabled=false");
        await db.exec("set role service_role");
        assert.equal(await query("select public.inference_hybrid_claim($1) as result",[digest]),null);
        assert.equal(await query("select public.inference_hybrid_sweep() as result"),1);
      }
      const terminal = await query("select body->>'reason' as result from inference_hybrid.revisions where ingestion_id=$1",[intake]);
      assert.equal(terminal,bytes>1_000_000 ? "unsupported_frame_size" : "deadline");
    }
    const colorIntake=randomUUID(), colorJob=randomUUID(), colorEvent=randomUUID();
    await db.exec("reset role");
    await db.exec("update inference_hybrid.stations set enabled=true,evidence_mode='shared_capture'");
    await db.query("insert into event_ingestions (id,analysis_job_id,organization_id,camera_id,agent_event_id,source_agent_id,started_at,expected_frame_count,status) values ($1,$2,$3,$4,$5,$6,now(),1,'receiving')",
      [colorIntake,colorJob,ids.org,ids.camera,colorEvent,ids.agent]);
    await db.query("insert into event_ingestion_frames values ($1,1400000)",[colorIntake]);
    await db.query("insert into analysis_jobs (id,organization_id,camera_id,agent_event_id,ingestion_id) values ($1,$2,$3,$4,$5)",
      [colorJob,ids.org,ids.camera,colorEvent,colorIntake]);
    await db.exec("set role service_role");
    assert.equal(await query("select public.inference_hybrid_admit($1) as result",[colorIntake]),true);
    const color=await query<{lease:string,evidenceMode:string}>("select public.inference_hybrid_claim($1) as result",[digest]);
    assert.equal(color?.evidenceMode,"shared_capture");
    const view = {organizationId:ids.org,cameraId:ids.camera,eventId:colorEvent,eventRevision:1,
      fallbackReason:"category_unqualified",status:"inconclusive"};
    assert.equal(await query(publication,[digest,colorIntake,color?.lease,JSON.stringify(view)]),null);
    assert.deepEqual(await query(publication,[digest,colorIntake,color?.lease,JSON.stringify({...view,evidenceMode:"shared_capture"})]),
      {accepted:true,duplicate:false});
    await db.exec("reset role");
    await db.exec("update inference_hybrid.stations set allow_luna=true");
    await db.exec("set role service_role");
    assert.equal(await query("select public.inference_hybrid_luna_authority($1,$2,1) as result",[digest,colorIntake]),null);
  } finally {
    await db.close();
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const original = readFileSync(new URL("../supabase/migrations/20261119002117_media_retention_reference_integrity.sql", import.meta.url),"utf8");
function definition(name:string) {
  const begin=original.toLowerCase().indexOf("create or replace function "+name);
  assert.ok(begin>=0);
  const open=original.indexOf("$function$",begin);
  const close=original.indexOf("$function$",open+10);
  assert.ok(close>open);
  return original.slice(begin,close+10)+";";
}
const detachAndFinalize=definition("private.monitoria_detach_event_sessions")+definition("public.purge_monitoria_trial_data");
const migration = readFileSync(new URL("../supabase/migrations/20261218203833_bounded_trial_purge_and_retention_health.sql", import.meta.url),"utf8");
const finalizerMigration = readFileSync(new URL("../supabase/migrations/20261218211759_bounded_trial_purge_finalizer_batches.sql", import.meta.url),"utf8");
const id = (n:number) => "00000000-0000-4000-8000-"+String(n).padStart(12,"0");

test("bounded trial purge keeps canonical finalization, credit history, authorization and exact scope; aggregate equals existing health semantics", async () => {
  const db = new PGlite();
  const rows = async(q:string)=>(await db.query<Record<string,unknown>>(q)).rows;
  const scalar = async(q:string)=>(await rows(q))[0].value;
  const request = () => "set request.jwt.claim.role='service_role'; set role service_role;";
  const batch = (trial=10,n=2)=>scalar(`select public.purge_monitoria_trial_event_batch_v1('${id(trial)}',${n}) as value`);
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema private;
      create function auth.role() returns text language sql stable as $$select current_setting('request.jwt.claim.role',true)$$;
      create function private.require_monitoria_service_role() returns void language plpgsql security definer set search_path='' as $$
      begin if coalesce((select auth.role()),'') <> 'service_role' then raise exception 'service_role_required'; end if; end;$$;
      revoke all on function private.require_monitoria_service_role() from public,anon,authenticated;
      grant execute on function private.require_monitoria_service_role() to service_role;
      create type public.asset_kind as enum('analysis_frame','event_keyframe','preserved_clip');
      create table public.trial_runs(id uuid primary key,organization_id uuid not null,status text,purge_after timestamptz,
        capture_started_at timestamptz,exploration_ends_at timestamptz,purged_at timestamptz,status_reason text,
        readiness_snapshot jsonb,updated_at timestamptz);
      create table public.cameras(id uuid primary key,organization_id uuid not null);
      create function public.resolve_camera_entitlement(uuid) returns table (camera_id uuid) language sql stable as $$ select $1 $$;
      create table public.analysis_jobs(id uuid primary key,trial_run_id uuid references trial_runs(id),organization_id uuid);
      create table public.events(id uuid primary key,trial_run_id uuid,organization_id uuid,camera_id uuid,
        deleted_at timestamptz,retention_snapshot jsonb not null default '{}',analysis_job_id uuid references analysis_jobs(id) on delete set null);
      create table public.storage_assets(id uuid primary key,trial_run_id uuid,event_id uuid references events(id) on delete cascade,
        deleted_at timestamptz,status text,retention_class text,kind asset_kind,organization_id uuid,analysis_job_id uuid references analysis_jobs(id) on delete cascade);
      create table public.visual_state_transitions(id uuid primary key,event_id uuid references events(id) on delete set null);
      create table public.site_operating_sessions(id uuid primary key,opening_event_id uuid references events(id) on delete set null,
        closing_event_id uuid references events(id) on delete set null,open_transition_id uuid references visual_state_transitions(id),
        close_transition_id uuid references visual_state_transitions(id),opening_precision text,closing_precision text);
      create table public.assistant_threads(id uuid primary key,organization_id uuid,created_at timestamptz);
      create table public.assistant_allowances(id uuid primary key, source text,source_reference_id uuid);
      create table public.assistant_usage_events(id uuid primary key,allowance_id uuid references assistant_allowances(id));
      create table public.aviso_dispatches(id uuid primary key,credit_usage_event_id uuid references assistant_usage_events(id));
      create table public.usage_events(id uuid primary key,trial_run_id uuid,organization_id uuid);
      create table public.analysis_verification_reservations(id uuid primary key,analysis_job_id uuid references analysis_jobs(id) on delete cascade);
      create table public.audit_logs(id bigint generated always as identity primary key,organization_id uuid,actor_user_id uuid,action text,entity_type text,entity_id text,metadata jsonb);
      grant usage on schema public,private,auth to service_role;
      grant all on all tables in schema public to service_role;
      grant usage,select on all sequences in schema public to service_role;
      insert into public.cameras values ('${id(1)}','${id(101)}'),('${id(2)}','${id(102)}'),('${id(3)}','${id(103)}');
      insert into public.trial_runs values
      ('${id(10)}','${id(101)}','expired',now()-interval '1 day',now()-interval '3 days',now()-interval '2 days',null,null,'{}',now()),
      ('${id(11)}','${id(102)}','exploration',now()+interval '1 day',now()-interval '3 days',now()+interval '1 day',null,null,'{}',now()),
      ('${id(12)}','${id(103)}','expired',now()-interval '1 day',now()-interval '3 days',now()-interval '2 days',null,null,'{}',now());
      insert into events(id,trial_run_id,organization_id,camera_id,deleted_at,retention_snapshot) values
        ('${id(20)}','${id(10)}','${id(101)}','${id(1)}',null,'{"longTermKeyframes":2}'),
        ('${id(21)}','${id(10)}','${id(101)}','${id(1)}',null,'{}'),
        ('${id(22)}','${id(10)}','${id(101)}','${id(1)}',now(),'{}'),
        ('${id(23)}','${id(11)}','${id(102)}','${id(2)}',null,'{"longTermKeyframes":0}'),
        ('${id(24)}','${id(12)}','${id(103)}','${id(3)}',null,'{}'),
        ('${id(25)}',null,'${id(102)}','${id(2)}',null,'{"longTermKeyframes":1}');
      insert into storage_assets(id,trial_run_id,event_id,deleted_at,status,retention_class,kind) values
        ('${id(30)}','${id(10)}','${id(20)}',now(),'deleted','long_term','event_keyframe'),
        ('${id(31)}','${id(10)}','${id(21)}',now(),'deleted','temporary','analysis_frame'),
        ('${id(32)}','${id(12)}','${id(24)}',null,'ready','temporary','analysis_frame'),
        ('${id(33)}','${id(11)}','${id(23)}',null,'ready','long_term','event_keyframe'),
        ('${id(34)}',null,'${id(25)}',null,'ready','temporary','analysis_frame'),
        ('${id(35)}',null,'${id(25)}',null,'ready','clip','preserved_clip');
      insert into visual_state_transitions values ('${id(40)}','${id(20)}');
      insert into site_operating_sessions values ('${id(41)}','${id(20)}','${id(23)}','${id(40)}',null,'visible_transition','strong_snapshot');
      insert into analysis_jobs values ('${id(50)}','${id(10)}','${id(101)}'),('${id(51)}','${id(11)}','${id(102)}'),('${id(62)}','${id(10)}','${id(101)}'),('${id(63)}','${id(10)}','${id(101)}');
      insert into analysis_verification_reservations values ('${id(70)}','${id(50)}'),('${id(71)}','${id(51)}');
      update storage_assets set organization_id='${id(101)}' where trial_run_id='${id(10)}';
      insert into storage_assets(id,trial_run_id,event_id,deleted_at,status,retention_class,kind,organization_id,analysis_job_id)
      values ('${id(72)}','${id(10)}',null,now(),'deleted','temporary','analysis_frame','${id(101)}','${id(50)}'),
             ('${id(73)}','${id(10)}',null,now(),'deleted','temporary','analysis_frame','${id(101)}',null);
      insert into usage_events values ('${id(52)}','${id(10)}','${id(101)}'),('${id(53)}','${id(11)}','${id(102)}'),('${id(74)}','${id(10)}','${id(101)}'),('${id(75)}','${id(10)}','${id(101)}');
      insert into assistant_threads values ('${id(54)}','${id(101)}',now()-interval '2.5 days'),('${id(55)}','${id(102)}',now()-interval '2.5 days');
      insert into assistant_allowances values ('${id(56)}','trial','${id(10)}'),('${id(57)}','trial','${id(10)}');
      insert into assistant_usage_events values ('${id(58)}','${id(56)}'),('${id(59)}','${id(57)}');
      insert into aviso_dispatches values ('${id(60)}','${id(56+2)}');
    `);
    await db.exec(detachAndFinalize);
    await db.exec("revoke all on function public.purge_monitoria_trial_data(uuid) from public,anon,authenticated; grant execute on function public.purge_monitoria_trial_data(uuid) to service_role;");
    await db.exec("begin;"+migration+"commit;");
    await db.exec("begin;"+finalizerMigration+"commit;");
    const oldHealth = `select coalesce(sum(mismatch),0)::bigint as value from (
      select e.organization_id,e.camera_id,count(*) filter(where e.deleted_at is null and coalesce(a.long_term_count,0)<>least(coalesce((e.retention_snapshot->>'longTermKeyframes')::integer,1)::bigint,coalesce(a.available_frame_count,0))) as mismatch
      from events e left join lateral(select count(*) filter(where s.deleted_at is null and s.retention_class='long_term') as long_term_count,count(*) filter(where s.deleted_at is null and s.kind<>'preserved_clip') as available_frame_count from storage_assets s where s.event_id=e.id) a on true group by 1,2
    ) h join cameras c on c.id=h.camera_id and c.organization_id=h.organization_id`;
    await db.exec("set role anon");
    await assert.rejects(batch(),/permission denied/);
    await assert.rejects(scalar("select public.retention_keyframe_health_total_v1() as value"),/permission denied/);
    await db.exec("reset role; set role authenticated");
    await assert.rejects(batch(),/permission denied/);
    await db.exec("reset role; set role service_role; set request.jwt.claim.role='authenticated'");
    await assert.rejects(batch(),/service_role_required/);
    await db.exec("reset role;"+request());
    assert.equal(await scalar("select public.retention_keyframe_health_total_v1() as value"),await scalar(oldHealth));
    assert.equal(Number(await scalar(oldHealth)),3);
    await assert.rejects(batch(11),/trial_not_ready_for_purge/);
    await assert.rejects(batch(12),/trial_storage_objects_not_deleted/);
    await assert.rejects(batch(10,101),/invalid_trial_purge_batch_limit/);
    assert.equal(await scalar("select count(*)::int as value from events"),6);
    // A rolled-back batch must not remove any event or create an audit record.
    await db.exec("begin;");
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:2});
    await db.exec("rollback;");
    assert.equal(await scalar("select count(*)::int as value from events"),6);
    assert.equal(await scalar("select count(*)::int as value from audit_logs"),0);
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:2});
    assert.equal(await scalar(`select status as value from trial_runs where id='${id(10)}'`),"expired");
    assert.equal(await scalar(`select opening_precision as value from site_operating_sessions where id='${id(41)}'`),"observed_only");
    assert.equal(await scalar(`select closing_event_id as value from site_operating_sessions where id='${id(41)}'`),id(23));
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:1});
    assert.equal(await scalar(`select status as value from trial_runs where id='${id(10)}'`),"expired");
    // No job batch may remove a linked asset of a different tenant or trial.
    await db.exec(`update storage_assets set organization_id='${id(102)}' where id='${id(72)}'`);
    await assert.rejects(batch(),/trial_job_dependency_scope_invalid/);
    assert.equal(await scalar("select count(*)::int as value from analysis_jobs"),4);
    await db.exec(`update storage_assets set organization_id='${id(101)}' where id='${id(72)}'`);
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:0,jobsDeleted:2});
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:0,jobsDeleted:1});
    assert.equal(await scalar("select count(*)::int as value from analysis_verification_reservations"),1);
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:0,assetRowsDeleted:1});
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:0,usageRowsDeleted:2});
    assert.deepEqual(await batch(),{success:true,status:"pending",trialId:id(10),eventsDeleted:0,usageRowsDeleted:1});
    assert.equal(await scalar(`select status as value from trial_runs where id='${id(10)}'`),"expired");
    const final = await batch() as Record<string, unknown>;
    assert.equal(final.status,"purged");
    assert.equal(final.success,true);
    assert.equal(await scalar(`select status as value from trial_runs where id='${id(10)}'`),"purged");
    assert.equal(await scalar("select count(*)::int as value from events"),3);
    assert.equal(await scalar("select count(*)::int as value from aviso_dispatches"),1);
    assert.equal(await scalar("select count(*)::int as value from assistant_usage_events"),1);
    assert.equal(await scalar("select count(*)::int as value from assistant_allowances"),1);
    assert.equal(await scalar("select sum((metadata->>'eventsDeleted')::int)::int as value from audit_logs where action='trial.purge_event_batch'"),3);
    assert.equal(await scalar("select count(*)::int as value from audit_logs where action='trial.purged'"),1);
    assert.equal((await batch() as Record<string,unknown>).duplicate,true);
    assert.equal(await scalar("select count(*)::int as value from audit_logs"),8);
    assert.equal(await scalar("select public.retention_keyframe_health_total_v1() as value"),await scalar(oldHealth));
  } finally {await db.close();}
});

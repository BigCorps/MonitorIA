import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {periodReviewState,parsePeriodDecision} from "../src/pdv-legal/rubi-human-review";

const id=(n:number)=>"80000000-0000-4000-8000-"+String(n).padStart(12,"0");
test("manual review accepts only a bounded decision, never converts an unknown count to zero",()=>{
 const form=new FormData();
 for(const [k,v] of Object.entries({session:id(1),source:"a".repeat(64),version:"0",decision:"checked",units:"",part:"1"}))form.set(k,v);
 assert.equal(parsePeriodDecision(form)?.units,null);
 form.set("units","0");
 assert.equal(parsePeriodDecision(form)?.units,0);
 for(const x of ["-1","1.2","1e2","10000","text"]){
  form.set("units",x);assert.equal(parsePeriodDecision(form),null);
 }
 form.set("units","4");
 for(const x of ["other","unclear","reopened"]){
  form.set("decision",x);assert.equal(parsePeriodDecision(form),null);
 }
 form.set("decision","recheck");form.set("part","451");assert.equal(parsePeriodDecision(form),null);
 form.set("part","2");form.append("version","1");assert.equal(parsePeriodDecision(form),null);
});

test("private SQL binds current period and report, serializes edits, reopens and expires independently from event reviews",async()=>{
 const db=new PGlite();
 const sql=(s:string)=>db.exec(s);
 const query=async<T>(s:string,params:unknown[]=[])=> (await db.query<{v:T}>(s,params)).rows[0].v;
 const slug="20261231201258_rubi_period_human_review.sql";
 const name="public.rubi_period_human_review_v1";
 const day="((now() at time zone 'America/Sao_Paulo')::date-1)";
 const start="(("+day+"+time '12:30:00.123456') at time zone 'America/Sao_Paulo')";
 const end="("+start+"+interval '2 minutes')";
 const invoke=(source:string|null=null,version:number|null=null,decision:string|null=null,units:number|null=null,
    actor=8,organization=1,offset="0 second")=>
   query<unknown>(`select ${name}('${id(organization)}','${id(2)}','${id(3)}','${id(4)}','${id(5)}','T1',
    '${id(7)}','${id(actor)}','${id(9)}',${day},${start}+$5::interval,${end},repeat('a',64),$1::text,$2::integer,$3::text,$4::integer) as v`,
   [source,version,decision,units,offset]);
 const read=async()=>periodReviewState.parse(await invoke());
 const count=()=>query<number>("select count(*)::int v from private.rubi_period_human_reviews");
 try{
  await sql(`
   create role anon; create role authenticated; create role service_role bypassrls;
   create schema private; grant usage on schema private to service_role;
   create table public.organization_members(organization_id uuid,user_id uuid);
   create table public.agent_pdv_modules(id uuid primary key,organization_id uuid,site_id uuid,provider text,enabled boolean,
    paused boolean,activated_at timestamptz,sales_visible_from timestamptz,config jsonb,revision bigint);
   create table public.agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid);
   create table public.operational_sessions(id uuid primary key,organization_id uuid,site_id uuid,camera_id uuid,
    started_at timestamptz,ended_at timestamptz,chapter_count int,status text,session_type text,updated_at timestamptz);
   create table public.events(id uuid primary key,operational_session_id uuid,organization_id uuid,site_id uuid,camera_id uuid,
    profile_id uuid,profile_version int,started_at timestamptz,ended_at timestamptz,human_verdict text,corrected_event_type text,
    updated_at timestamptz,deleted_at timestamptz,expires_at timestamptz);
   create table public.operational_session_events(id uuid,event_id uuid,session_id uuid,organization_id uuid,chapter_order int,chapter_type text);
   create table public.onii_daily_facts(module_id uuid,local_date date,sale_id text,review_channel text,fact jsonb);
   create table public.agent_pdv_receipts(module_id uuid,terminal_id text,sale_id text,receipt jsonb,revision int);
   grant all on all tables in schema public to service_role;
   insert into public.organization_members values('${id(1)}','${id(8)}'),('${id(1)}','${id(20)}'),('${id(11)}','${id(21)}');
   insert into public.agent_pdv_modules values('${id(5)}','${id(1)}','${id(2)}','onii',true,false,now()-interval '30 days',null,
    '{"kind":"onii_daily_file_v1","oniiVisitReview":{"version":1,"enabled":true}}',1);
   insert into public.agent_pdv_terminals values('${id(5)}','T1','${id(4)}');
   insert into public.operational_sessions values('${id(9)}','${id(1)}','${id(2)}','${id(3)}',${start},${end},1,'completed','visitor_stay',now());
   insert into public.events values('${id(10)}','${id(9)}','${id(1)}','${id(2)}','${id(3)}','${id(7)}',1,${start},${end},null,null,now(),null,now()+interval '10 days');
   insert into public.operational_session_events values('${id(12)}','${id(10)}','${id(9)}','${id(1)}',1,'other');
   insert into public.onii_daily_facts values('${id(5)}',${day},'synthetic','tef','{"item":1}');
   insert into public.agent_pdv_receipts values('${id(5)}','T1','synthetic','{"total":1}',1);
  `);
  await sql("begin;"+readFileSync("supabase/migrations/"+slug,"utf8")+"commit;");
  for(const role of ["authenticated","anon"]){
   assert.equal(await query<boolean>(`select has_function_privilege('${role}',oid,'EXECUTE') v from pg_proc where proname='rubi_period_human_review_v1'`),false);
   assert.equal(await query<boolean>(`select has_table_privilege('${role}','private.rubi_period_human_reviews','SELECT,INSERT,UPDATE,DELETE') v`),false);
  }
  await sql("set role service_role");
  const first=await read();assert.equal(first.version,0);assert.equal(first.decision,null);
  assert.equal(await invoke(null,null,null,null,21),null);
  assert.equal(await invoke(null,null,null,null,21,11),null);
  assert.equal(await invoke(null,null,null,null,8,1,"1 microsecond"),null);
  assert.equal(await invoke(first.source,0,"unclear",1),null);
  assert.equal(await invoke(first.source,0,"invalid"),null);
  const saved={state:"saved"},conflict={state:"conflict"};
  assert.deepEqual(await invoke(first.source,0,"reopened"),conflict);
  assert.deepEqual(await invoke(first.source,0,"checked",0),saved);
  assert.deepEqual(await invoke(first.source,0,"checked",0),saved);
  assert.deepEqual(await invoke(first.source,0,"checked",0,20),conflict);
  assert.equal(await count(),1);
  const previous=await read();assert.equal(previous.units,0);assert.equal(previous.version,1);
  assert.equal(await query<boolean>(`select expires_at=${start}+interval '168 hours' v from private.rubi_period_human_reviews`),true);
  assert.equal(await query<boolean>(`select human_verdict is null v from public.events`),true);
  await sql(`update public.onii_daily_facts set fact='{"item":2}'`);
  assert.deepEqual(await invoke(first.source,1,"recheck"),conflict);
  const revised=await read();assert.equal(revised.changed,true);assert.equal(revised.decision,null);assert.equal(revised.units,null);
  assert.deepEqual(await invoke(revised.source,1,"unclear"),saved);
  const second=await read();assert.equal(second.decision,"unclear");assert.equal(second.units,null);
  assert.deepEqual(await invoke(second.source,2,"reopened"),saved);
  assert.equal((await read()).decision,"reopened");
  await sql(`update public.agent_pdv_receipts set receipt='{"total":2}'`);
  assert.deepEqual(await invoke(second.source,3,"checked",1),conflict);
  const third=await read();assert.equal(third.changed,true);
  await sql("update public.events set corrected_event_type='corrected'");
  assert.deepEqual(await invoke(third.source,3,"checked",1),conflict);
  await sql("update public.events set human_verdict='irrelevant'");assert.equal(await invoke(),null);
  await sql("update public.events set human_verdict=null, expires_at=now()-interval '1 hour'");assert.equal(await invoke(),null);
  await sql("delete from public.events");assert.equal(await count(),0);
  await sql("reset role;begin;"+readFileSync("supabase/rollback/rollback_"+slug,"utf8")+"commit;");
  assert.equal(await query<boolean>("select has_function_privilege('service_role',oid,'EXECUTE') v from pg_proc where proname='rubi_period_human_review_v1'"),false);
 }finally{await db.close();}
});

import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {periodReviewState,parsePeriodDecision,periodMovementBalance} from "../src/pdv-legal/rubi-human-review";

const id=(n:number)=>"80000000-0000-4000-8000-"+String(n).padStart(12,"0");
test("manual review accepts only a bounded decision, never converts an unknown count to zero",()=>{
 const form=new FormData();
 for(const [k,v] of Object.entries({session:id(1),source:"a".repeat(64),version:"0",decision:"checked",units:"",taken:"",returned:"",part:"1"}))form.set(k,v);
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

test("counts are independent, partial, bounded and distinguish an explicitly blank control from a missing one",()=>{
 const form=new FormData();
 for(const [k,v] of Object.entries({session:id(1),source:"a".repeat(64),version:"1",decision:"recheck",units:"",taken:"0",returned:"2",part:"3"}))form.set(k,v);
 const partial=parsePeriodDecision(form);assert.ok(partial);
 assert.equal(partial.units,null);assert.equal(partial.taken,0);assert.equal(partial.returned,2);
 assert.equal(periodMovementBalance(partial),-2);
 assert.equal(periodMovementBalance({taken:0,returned:null}),null);
 assert.equal(periodMovementBalance({taken:null,returned:2}),null);
 assert.equal(periodMovementBalance({taken:4,returned:4}),0);
 for(const key of ["taken","returned","units"] as const){
  const previous=form.get(key) as string;
  form.delete(key);assert.equal(parsePeriodDecision(form),null);
  for(const value of ["-1","01"," 2","3.5","1e3","10000"]){
   form.set(key,value);assert.equal(parsePeriodDecision(form),null);
  }
  form.set(key,"9999");assert.equal(parsePeriodDecision(form)?.[key],9999);
  form.append(key,"");assert.equal(parsePeriodDecision(form),null);
  form.set(key,previous);
 }
 for(const choice of ["unclear","reopened"]){
  form.set("decision",choice);form.set("taken","0");
  assert.equal(parsePeriodDecision(form),null);
  for(const key of ["units","taken","returned"])form.delete(key);
  assert.equal(parsePeriodDecision(form)?.decision,choice);
 }
});

async function reviewFixture(){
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
 const read=async()=>periodReviewState.parse({...(await invoke() as object),taken:null,returned:null});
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
  return {db,sql,query,read,count,invoke,start,end,day,slug};
 }catch(e){await db.close();throw e;}
}

test("private SQL binds current period and report, serializes edits, reopens and expires independently from event reviews",async()=>{
 const {db,sql,query,read,count,invoke,start,slug}=await reviewFixture();
 try{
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

test("movement reviews upgrade in place, protect legacy writes, version each correction and invalidate all counts",async()=>{
 const {db,sql,query,count,invoke:legacy,start,end,day}=await reviewFixture();
 const slug="20261231212700_rubi_period_human_movements.sql";
 const saved={state:"saved"},conflict={state:"conflict"};
 const rpc=(source:string|null=null,version:number|null=null,choice:string|null=null,
   taken:number|null=null,returned:number|null=null,units:number|null=null,actor=8)=>
   query<unknown>(`select public.rubi_period_human_review_v2('${id(1)}','${id(2)}','${id(3)}','${id(4)}','${id(5)}','T1',
    '${id(7)}','${id(actor)}','${id(9)}',${day},${start},${end},repeat('a',64),$1::text,$2::integer,$3::text,$4::integer,$5::integer,$6::integer) as v`,
    [source,version,choice,units,taken,returned]);
 const read=async()=>periodReviewState.parse(await rpc());
 try{
  await sql("set role service_role");
  const first=await legacy() as {source:string};
  assert.deepEqual(await legacy(first.source,0,"checked",5),saved);
  const original=await legacy();
  await sql("reset role;begin;"+readFileSync("supabase/migrations/"+slug,"utf8")+"commit;");
  for(const fn of ["rubi_period_human_review_v1","rubi_period_human_review_v2","rubi_period_human_review_core"]){
   for(const role of ["authenticated","anon","service_role"]){
    assert.equal(await query<boolean>(`select has_function_privilege('${role}',oid,'EXECUTE') v from pg_proc where proname='${fn}'`),role==="service_role");
   }
  }
  await sql("set role service_role");
  assert.deepEqual(await legacy(),original);
  assert.deepEqual(await rpc(),{...(original as object),taken:null,returned:null});
  assert.deepEqual(await legacy(first.source,1,"recheck",4),saved);
  const {source}=await read();assert.equal(source,first.source);
  assert.equal(await rpc(source,2,"checked",1,2,0,21),null);
  assert.equal(await rpc(source,2,"unclear",0),null);
  assert.equal(await rpc(source,2,"reopened",null,0),null);
  assert.equal(await rpc(source,2,"checked",10000),null);
  assert.equal(await rpc(source,2,"recheck",null,-1),null);
  assert.deepEqual(await rpc(source,2,"checked",3,1,0),saved);
  assert.deepEqual(await rpc(source,2,"checked",3,1,0),saved);
  assert.deepEqual(await rpc(source,2,"checked",3,1,0,20),conflict);
  assert.deepEqual(await rpc(source,2,"checked",3,0,0),conflict);
  assert.deepEqual(await rpc(source,2,"checked",4,1,0),conflict);
  assert.equal(await count(),3);
  const current=await read();
  assert.equal(periodMovementBalance(current),2);assert.equal(current.units,0);
  const {taken,returned,...oldShape}=current;
  assert.equal(taken,3);assert.equal(returned,1);assert.deepEqual(await legacy(),oldShape);
  assert.deepEqual(await legacy(source,3,"checked",0),conflict);
  assert.deepEqual(await legacy(source,3,"reopened"),conflict);
  assert.deepEqual(await rpc(source,3,"checked",3,0,0),saved);
  assert.deepEqual(await rpc(source,4,"checked",null,0,0),saved);
  const partial=await read();assert.equal(partial.version,5);assert.equal(partial.taken,null);
  assert.equal(partial.returned,0);assert.equal(partial.units,0);assert.equal(periodMovementBalance(partial),null);
  assert.deepEqual(await legacy(source,5,"unclear"),conflict);
  assert.deepEqual(await rpc(source,5,"reopened"),saved);
  const reopened=await read();assert.equal(reopened.decision,"reopened");
  assert.deepEqual([reopened.taken,reopened.returned,reopened.units],[null,null,null]);
  assert.deepEqual(await rpc(source,6,"checked",0,1,5),saved);
  await sql(`update public.agent_pdv_receipts set receipt='{"total":2}'`);
  assert.deepEqual(await rpc(source,7,"recheck",1,1,5),conflict);
  const changed=await read();assert.equal(changed.changed,true);
  assert.deepEqual([changed.decision,changed.taken,changed.returned,changed.units],[null,null,null,null]);
  assert.deepEqual(await rpc(changed.source,7,"recheck",7,3,1),saved);
  await sql("update public.events set corrected_event_type='corrected'");
  const revised=await read();assert.equal(revised.changed,true);
  assert.deepEqual([revised.taken,revised.returned,revised.units],[null,null,null]);
  assert.deepEqual(await rpc(revised.source,8,"checked",7,4,1),saved);
  await sql("reset role;begin;"+readFileSync("supabase/rollback/rollback_"+slug,"utf8")+"commit;set role service_role");
  assert.equal(await query<boolean>("select has_function_privilege('service_role',oid,'EXECUTE') v from pg_proc where proname='rubi_period_human_review_v2'"),false);
  assert.deepEqual(await legacy(revised.source,9,"checked",1),conflict);
  assert.equal(await count(),9);
  assert.equal(await query<number>("select taken_units v from private.rubi_period_human_reviews where version=3"),3);
  await sql("delete from public.events");assert.equal(await count(),0);
 }finally{await db.close();}
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { webhookV1 } from "../src/pdv/webhook-v1-contract";

const hash="a".repeat(64), otherHash="b".repeat(64);
const event=(revision:number,eventId="evt-"+revision,store="anibol",terminal="synthetic-terminal")=>webhookV1.parse({
 schema_version:"1.0",event_id:eventId,event:"sale.started",occurred_at:"2026-12-09T12:00:00-03:00",revision,store_id:store,terminal_id:terminal,
 sale:{id:"synthetic-sale",started_at:"2026-12-09T12:00:00-03:00",completed_at:null,cancelled_at:null,abandoned_at:null,status:"open",currency:"BRL",total_amount:0,total_quantity:0,items:[],payments:[]}
});
test("sandbox enforces scope, authorization, durable idempotency and immutable revisions",async()=>{
 const db=new PGlite();
 try{
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  await db.exec(readFileSync("docs/pdv-webhook/sandbox-schema-candidate.sql","utf8"));
  await db.query("insert into public.pdv_sandbox_integrations_v1(token_hash,store_id,terminals,enabled,expires_at) values($1,'anibol',ARRAY['synthetic-terminal'],true,now()+interval '1 day'),($2,'other-store',ARRAY['synthetic-terminal'],true,now()+interval '1 day')",[hash,otherHash]);
  const accept=async(payload:ReturnType<typeof event>,key=hash)=>(await db.query<{status:string}>("select public.pdv_sandbox_accept_v1($1,$2::jsonb) as status",[key,JSON.stringify(payload)])).rows[0]?.status;
  const permissions=(await db.query<{anon_exec:boolean;auth_exec:boolean;anon_read:boolean;worker_exec:boolean;rls:boolean}>("select has_function_privilege('anon','public.pdv_sandbox_accept_v1(text,jsonb)','EXECUTE') anon_exec, has_function_privilege('authenticated','public.pdv_sandbox_accept_v1(text,jsonb)','EXECUTE') auth_exec, has_table_privilege('anon','public.pdv_sandbox_events_v1','SELECT') anon_read, has_function_privilege('service_role','public.pdv_sandbox_accept_v1(text,jsonb)','EXECUTE') worker_exec, (select bool_and(relrowsecurity) from pg_class where oid in ('public.pdv_sandbox_events_v1'::regclass,'public.pdv_sandbox_integrations_v1'::regclass)) rls")).rows[0];
  assert.deepEqual(permissions,{anon_exec:false,auth_exec:false,anon_read:false,worker_exec:true,rls:true});
  assert.equal(await accept(event(1),"c".repeat(64)),"unauthorized");
  assert.equal(await accept(event(1,"evt-1","fazenda-real-ii")),"store_forbidden");
  assert.equal(await accept(event(1,"evt-1","anibol","not-allowed")),"terminal_forbidden");
  assert.equal(await accept(event(1),otherHash),"store_forbidden");
  assert.equal(await accept(event(1)),"accepted");
  assert.equal(await accept(event(1)),"duplicate");
  assert.equal(await accept(event(1,"conflicting-revision")),"conflict");
  assert.equal(await accept(event(2,"evt-1")),"conflict");
  assert.equal(await accept(event(3)),"accepted_gap");
  assert.equal(await accept(event(2)),"historical");
  assert.equal(await accept(event(2)),"duplicate");
  const latest=(await db.query<{revision:string;event_id:string}>("select revision::text,event_id from public.pdv_sandbox_events_v1 order by revision desc limit 1")).rows[0];
  assert.deepEqual(latest,{revision:"3",event_id:"evt-3"});
  assert.equal(await accept(event(1,"evt-1","other-store"),otherHash),"accepted");
  await db.query("update public.pdv_sandbox_integrations_v1 set enabled=false where token_hash=$1",[hash]);
  assert.equal(await accept(event(4)),"unauthorized");
  await db.query("update public.pdv_sandbox_integrations_v1 set enabled=true,expires_at=now()-interval '1 second' where token_hash=$1",[hash]);
  assert.equal(await accept(event(4)),"unauthorized");
  await db.query("update public.pdv_sandbox_integrations_v1 set expires_at=now()+interval '1 day',rate_window=now(),rate_count=60 where token_hash=$1",[hash]);
  assert.equal(await accept(event(4)),"rate_limited");
  assert.equal((await db.query<{n:number}>("select count(*)::int n from public.pdv_sandbox_events_v1")).rows[0]?.n,4);
 }finally{await db.close();}
});

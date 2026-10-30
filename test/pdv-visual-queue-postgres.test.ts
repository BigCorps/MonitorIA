import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
const org="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002",camera="00000000-0000-4000-8000-000000000003",session="00000000-0000-4000-8000-000000000004";
async function setup(){
  const db=new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
  create table public.organizations(id uuid primary key);
  create table public.cameras(id uuid primary key,organization_id uuid);
  create table public.operational_sessions(id uuid primary key,organization_id uuid,camera_id uuid,ended_at timestamptz);`);
  await db.exec(readFileSync("supabase/migrations/20261027190220_pdv_visual_queue_off.sql","utf8"));
  await db.exec(readFileSync("supabase/migrations/20261027194524_pdv_visual_retry_off.sql","utf8"));
  await db.query("insert into organizations values ($1),($2)",[org,other]);
  await db.query("insert into cameras values($1,$2)",[camera,org]);
  await db.query("insert into operational_sessions values($1,$2,$3,now())",[session,org,camera]);
  await db.query("insert into pdv_visual_pilot_gates(organization_id) values($1)",[org]);
  return db;
}
async function enqueue(db:PGlite,tenant=org,rev=1,digest="a".repeat(64)){
  const x=await db.query<{id:string|null}>("select pdv_visual_enqueue($1,$2,$3,$4,$5,now()+interval '1 hour') id",[tenant,session,camera,rev,digest]);return x.rows[0]!.id;
}
async function claim(db:PGlite,tenant=org){return (await db.query<{job_id:string;token:string}>("select * from pdv_visual_claim($1,30)",[tenant])).rows[0]??null;}
test("gate OFF, isolamento, idempotência e fencing",async()=>{
 const db=await setup();try{
  assert.equal(await enqueue(db),null);
  await db.query("update pdv_visual_pilot_gates set enabled=true where organization_id=$1",[org]);
  const id=await enqueue(db);assert.ok(id);assert.equal(await enqueue(db),id);
  assert.equal(await enqueue(db,org,1,"b".repeat(64)),null);
  assert.equal(await enqueue(db,other),null);assert.equal(await claim(db,other),null);
  const claims=await Promise.all([claim(db),claim(db),claim(db)]);
  assert.equal(claims.filter(Boolean).length,1);
  const a=claims.find(Boolean)!;assert.ok(a);assert.equal(await claim(db),null);
  assert.equal((await db.query<{ok:boolean}>("select pdv_visual_finish($1,$2,$3,'video_gap') ok",[other,id,a.token])).rows[0]!.ok,false);
  await db.query("update pdv_visual_jobs set leased_until=now()-interval '1 second' where id=$1",[id]);
  const b=await claim(db);assert.ok(b);assert.notEqual(b.token,a.token);
  assert.equal((await db.query<{ok:boolean}>("select pdv_visual_finish($1,$2,$3,'video_gap') ok",[org,id,a.token])).rows[0]!.ok,false);
  assert.equal((await db.query<{ok:boolean}>("select pdv_visual_finish($1,$2,$3,'video_gap') ok",[org,id,b.token])).rows[0]!.ok,true);
  const p=await db.query<{user_exec:boolean;worker_exec:boolean;user_read:boolean}>("select has_function_privilege('authenticated','public.pdv_visual_claim(uuid,integer)','EXECUTE') user_exec,has_function_privilege('service_role','public.pdv_visual_claim(uuid,integer)','EXECUTE') worker_exec,has_table_privilege('authenticated','public.pdv_visual_jobs','SELECT') user_read");
  assert.deepEqual(p.rows[0],{user_exec:false,worker_exec:true,user_read:false});
 }finally{await db.close();}
});
test("desabilitar gate impede conclusão e tentativas são limitadas por sessão",async()=>{
 const db=await setup();try{
  await db.query("update pdv_visual_pilot_gates set enabled=true where organization_id=$1",[org]);
  const id=await enqueue(db);const a=await claim(db);assert.ok(id&&a);
  await db.query("update pdv_visual_pilot_gates set enabled=false where organization_id=$1",[org]);
  assert.equal((await db.query<{ok:boolean}>("select pdv_visual_finish($1,$2,$3,'video_gap') ok",[org,id,a.token])).rows[0]!.ok,false);
  await db.query("update pdv_visual_pilot_gates set enabled=true where organization_id=$1",[org]);
  for(let i=0;i<2;i++){await db.query("update pdv_visual_jobs set leased_until=now()-interval '1 second' where id=$1",[id]);assert.ok(await claim(db));}
  await db.query("update pdv_visual_jobs set leased_until=now()-interval '1 second' where id=$1",[id]);assert.equal(await claim(db),null);
  assert.ok(await enqueue(db,org,2));assert.equal(await claim(db),null);
 }finally{await db.close();}
});

test("retry usa fencing e backoff sem consumir nova tentativa imediatamente",async()=>{
 const db=await setup();try{
  await db.query("update pdv_visual_pilot_gates set enabled=true where organization_id=$1",[org]);
  const id=await enqueue(db);const a=await claim(db);assert.ok(a);
  const retry=async(t:string)=>(await db.query<{ok:boolean}>("select pdv_visual_retry($1,$2,$3) ok",[org,id,t])).rows[0]!.ok;
  assert.equal(await retry(other),false);assert.equal(await retry(a.token),true);assert.equal(await claim(db),null);
  await db.query("update pdv_visual_jobs set retry_after=now()-interval '1 second' where id=$1",[id]);
  const b=await claim(db);assert.ok(b);assert.notEqual(a.token,b.token);assert.equal(await retry(a.token),false);
 }finally{await db.close();}
});

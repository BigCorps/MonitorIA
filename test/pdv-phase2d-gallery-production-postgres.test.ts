import test from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";
import {readFile} from "node:fs/promises";
const migration=await readFile(new URL("../supabase/migrations/20261220195600_phase2d_gallery_production_queue.sql",import.meta.url),"utf8");
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const org=id(1),camera=id(2),agent=id(3),site=id(4),clip=id(5),other=id(6),worker="a".repeat(64),sha="b".repeat(64),etag="c".repeat(32);
test("production gallery queue: default-off, exact scope, signed-request replay, single lease, source revocation, immutable fallback and canonical save",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`
  create role anon;create role authenticated;create role service_role bypassrls;
  create schema private;create schema storage;
  create table pdv_sale_clips(id uuid primary key,organization_id uuid,camera_id uuid,agent_id uuid,zone_id uuid,local_module_id uuid,branch_code text,terminal_id text,sale_id text,part_index int,part_count int,
   content_sha256 text,byte_size int,requested_start_at timestamptz,requested_end_at timestamptz,actual_duration_seconds numeric,ready_at timestamptz,display_gallery_retry_at timestamptz,expires_at timestamptz,legacy_organization_id uuid,status text,display_gallery jsonb,claim_token uuid,lease_expires_at timestamptz);
  create table cameras(id uuid primary key,organization_id uuid,site_id uuid,pairing_status text);
  create table agents(id uuid primary key,organization_id uuid,site_id uuid,status text);
  create table agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
  create table camera_entitlements(camera_id uuid,organization_id uuid,monitoring_allowed boolean,clip_enabled boolean,plan_code text,access_source text,capture_ends_at timestamptz,grace_ends_at timestamptz,period_ends_at timestamptz);
  create table storage.buckets(id text primary key,public boolean);
  create table storage.objects(bucket_id text,name text,version text,updated_at timestamptz,metadata jsonb,primary key(bucket_id,name));
  grant usage on schema public,private,storage to service_role,authenticated;
  grant all on all tables in schema public,storage to service_role;
  insert into cameras values('${camera}','${org}','${site}','paired');
  insert into agents values('${agent}','${org}','${site}','online');
  insert into agent_cameras values('${agent}','${camera}',true);
  insert into camera_entitlements values('${camera}','${org}',true,true,'intensive','subscription',now()+interval '1 hour',null,now()+interval '1 hour');
  insert into storage.buckets values('pdv-sale-clips',false);
  insert into pdv_sale_clips select x::uuid,'${org}','${camera}','${agent}','${id(7)}','${id(8)}','1','1','sale',0,1,'${sha}',10000,now()-interval '2 minutes',now()-interval '1 minute',60,now()-interval '30 seconds',now()-interval '10 seconds',now()+interval '1 hour',null,'ready',null,null,null from unnest(array['${clip}','${other}']) x;
  insert into storage.objects select 'pdv-sale-clips','${org}/${camera}/'||x||'.mp4','version-1',now()-interval '40 seconds',jsonb_build_object('size',10000,'mimetype','video/mp4','eTag','${etag}') from unnest(array['${clip}','${other}']) x;
  `);
  await db.exec(migration);
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select * from phase2d_gallery_jobs"));
  await assert.rejects(db.query("select * from phase2d_gallery_workers"));
  await assert.rejects(db.query("select public.request_phase2d_gallery_v1('claim',$1,0,$2,null,null)",[worker,id(99)]));
  await db.exec("reset role;set role service_role");
  const retry=(c:string)=>db.query<{r:string}>("select display_gallery_retry_at::text r from pdv_sale_clips where id=$1",[c]).then(r=>r.rows[0]!.r);
  const enqueue=async(c=clip,o=org,a=agent)=>db.query<{ok:boolean}>("select public.enqueue_phase2d_gallery_v1($1,$2,$3,$4,$5,$6) ok",[c,o,camera,a,sha,await retry(c)]).then(r=>r.rows[0]!.ok);
  let last=0;
  const time=async()=>last=Math.max(last+1,(await db.query<{ms:string}>("select (extract(epoch from clock_timestamp())*1000)::bigint::text ms")).rows.map(r=>Number(r.ms))[0]!);
  async function request(action:"claim"|"begin",t:number,n:string,j:string|null=null,l:string|null=null,w=worker){
   return db.query<{v:any}>("select public.request_phase2d_gallery_v1($1,$2,$3,$4,$5,$6) v",[action,w,t,n,j,l]).then(r=>r.rows[0]!.v);
  }
  assert.equal(await enqueue(),false);
  await db.query("insert into phase2d_gallery_workers(fingerprint,enabled) values($1,true)",[worker]);
  await db.query("insert into phase2d_gallery_scopes(organization_id,camera_id,agent_id,worker_fingerprint,enabled) values($1,$2,$3,$4,true)",[org,camera,agent,worker]);
  assert.equal(await enqueue(),false); // offline worker: no defer
  const t=await time();assert.deepEqual(await request("claim",t,id(91)),{state:"idle"});assert.equal(await request("claim",t,id(91)),null);
  assert.equal(await enqueue(clip,id(99)),false);
  assert.equal(await enqueue(),true);assert.equal(await enqueue(),false);
  assert.equal(await enqueue(other),true);
  const claim=await request("claim",await time(),id(92));assert.equal(claim.state,"leased");
  assert.equal(claim.snapshot.clipId,clip);assert.equal(claim.snapshot.etag,'"'+etag+'"');
  assert.equal(await request("claim",await time(),id(93),null,null,"d".repeat(64)),null);
  assert.deepEqual(await request("claim",await time(),id(94)),{state:"idle"});
  const advance=async(action:string,g:any=null)=>db.query<{ok:boolean}>("select public.advance_phase2d_gallery_v1($1,$2,$3,$4,now()+interval '40 seconds',$5::jsonb) ok",[action,worker,claim.id,claim.leaseId,g===null?null:JSON.stringify(g)]).then(r=>r.rows[0]!.ok);
  await db.exec("update storage.objects set version='version-2' where name like '%"+clip+".mp4'");
  assert.equal(await advance("seal"),false);
  await db.exec("update storage.objects set version='version-1' where name like '%"+clip+".mp4'");
  assert.equal(await advance("seal"),true);assert.equal(await advance("seal"),false);
  const beginTime=await time();assert.equal((await request("begin",beginTime,id(95),claim.id,claim.leaseId)).state,"completing");
  assert.equal(await request("begin",beginTime,id(95),claim.id,claim.leaseId),null);
  const gallery={videoSha256:sha,version:2,jobId:claim.id,frames:[{role:"start"},{role:"middle"},{role:"end"}]};
  await db.exec("update phase2d_gallery_scopes set enabled=false,revoked_at=now()");
  assert.equal(await advance("save",gallery),false);
  await db.exec("update phase2d_gallery_scopes set enabled=true,revoked_at=null");
  assert.equal(await advance("save",gallery),true);assert.equal(await advance("save",gallery),false);
  assert.deepEqual((await db.query("select display_gallery from pdv_sale_clips where id=$1",[clip])).rows,[{display_gallery:gallery}]);
  assert.deepEqual((await db.query("select display_gallery from pdv_sale_clips where id=$1",[other])).rows,[{display_gallery:null}]);
  // A failed/expired offer is not re-enqueued: the original cron can use
  // its unchanged CAS once retry_at becomes due.
  await db.query("update pdv_sale_clips set display_gallery_retry_at=now()-interval '1 second' where id=$1",[other]);
  assert.equal(await enqueue(other),false);
 }finally{await db.close();}
});

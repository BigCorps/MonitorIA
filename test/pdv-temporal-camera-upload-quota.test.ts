import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";

const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const org=id(1),other=id(2),site=id(3),a=id(4),b=id(5),ma=id(6),mb=id(7),ca=id(8),cb=id(9),zone=id(10);
const bytes=524288000;
const digest="a".repeat(64);

test("explicit fiscal camera upload budgets isolate two paid cameras and retain legacy budget and replay",async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table organizations(id uuid primary key);
 create table sites(id uuid primary key);
 create table agents(id uuid primary key,organization_id uuid,site_id uuid,status text);
 create table cameras(id uuid primary key,organization_id uuid,site_id uuid,pairing_status text);
 create table agent_pdv_modules(id uuid primary key,organization_id uuid,site_id uuid,agent_id uuid,branch_code text,enabled bool,paused bool,activated_at timestamptz,provider text,sales_visible_from timestamptz);
 create table agent_cameras(agent_id uuid,camera_id uuid,enabled bool);
 create table camera_entitlements(organization_id uuid,camera_id uuid,monitoring_allowed bool,clip_enabled bool,plan_code text);
 create table agent_pdv_terminals(module_id uuid,camera_id uuid,terminal_id text,zone_id uuid);
 create table agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text,sale_received_at timestamptz);
 create table pdv_temporal_gates(organization_id uuid primary key,enabled bool);
 create table pdv_sale_clips(id uuid primary key,organization_id uuid,camera_id uuid,agent_id uuid,local_module_id uuid,branch_code text,terminal_id text,zone_id uuid,sale_id text,status text,expires_at timestamptz,lease_expires_at timestamptz,visual_submitted bool,ready_at timestamptz,next_attempt_at timestamptz,content_sha256 text,byte_size bigint);
 create table pdv_temporal_upload_reservations(organization_id uuid,session_id uuid,digest text,byte_size bigint,frames jsonb,created_at timestamptz default now(),primary key(organization_id,session_id));`);
 await db.exec(readFileSync("supabase/changes/pdv_temporal_camera_upload_quota.sql","utf8"));
 await db.query("insert into organizations values($1),($2)",[org,other]);
 await db.query("insert into pdv_temporal_gates values($1,true),($2,true)",[org,other]);
 for(const [agent,module,camera] of [[a,ma,ca],[b,mb,cb]]){
  await db.query("insert into agents values($1,$2,$3,'online')",[agent,org,site]);
  await db.query("insert into cameras values($1,$2,$3,'paired')",[camera,org,site]);
  await db.query("insert into agent_pdv_modules values($1,$2,$3,$4,'1',true,false,now()-interval '1 day','syndata',null)",[module,org,site,agent]);
  await db.query("insert into agent_cameras values($1,$2,true)",[agent,camera]);
  await db.query("insert into camera_entitlements values($1,$2,true,true,'intensive')",[org,camera]);
  await db.query("insert into agent_pdv_terminals values($1,$2,'2',$3)",[module,camera,zone]);
  await db.query("insert into agent_pdv_receipts values($1,'sale','2',now())",[module]);
 }
 const clip=async(session:string,camera:string,module:string,agent:string,terminal="2")=>db.query("insert into pdv_sale_clips values($1,$2,$3,$4,$5,'1',$6,$7,'sale','ready',now()+interval '1 day',null,false,now()-interval '3 minutes',now()+interval '3 minutes',repeat('a',64),50000)",[session,org,camera,agent,module,terminal,zone]);
 const reserve=async(session:string,size=1000,organization=org,hash=digest)=> (await db.query<{ok:boolean}>("select pdv_temporal_reserve_upload($1,$2,$3,$4,'[]'::jsonb) ok",[organization,session,hash,size])).rows[0]!.ok;
 // 205 historic reservations exactly fill A's former org quota, using actual clip identity.
 await db.query("insert into pdv_sale_clips(id,organization_id,camera_id,local_module_id) select gen_random_uuid(),$1,$2,$3 from generate_series(1,205)",[org,ca,ma]);
 await db.query("insert into pdv_temporal_upload_reservations(organization_id,session_id,digest,byte_size,frames) select organization_id,id,repeat('a',64),case when row_number() over(order by id)=205 then 2048000 else 2560000 end,'[]'::jsonb from pdv_sale_clips",[]);
 // 204 * 2,560,000 + 2,048,000 = 524,288,000.
 assert.equal((await db.query<{b:string}>("select sum(byte_size)::text b from pdv_temporal_upload_reservations")).rows[0]!.b,String(bytes));
 const sa=id(20),sb=id(21),bad=id(22),next=id(23),revoked=id(24);
 await clip(sa,ca,ma,a);await clip(sb,cb,mb,b);await clip(bad,cb,mb,b,"9");await clip(next,cb,mb,b);await clip(revoked,cb,mb,b);
 assert.equal(await reserve(sb),false,"no opt-in: legacy shared limit");
 await db.query("insert into pdv_temporal_camera_upload_grants(organization_id,camera_id,module_id,enabled) values($1,$2,$3,true),($1,$4,$5,true)",[org,ca,ma,cb,mb]);
 assert.equal(await reserve(sa),false,"A cannot exceed its own amount");
 assert.equal(await reserve(bad),false,"wrong terminal cannot take extra capacity");
 assert.equal(await reserve(id(25)),false,"unscoped caller still bound by legacy aggregate");
 assert.equal(await reserve(sb),true,"B gets its own paid camera capacity");
 assert.equal(await reserve(sb),true,"identical replay not charged twice");
 assert.equal(await reserve(sb,1001),false);
 assert.equal(await reserve(sb,1000,org,"b".repeat(64)),false);
 assert.equal((await db.query<{camera:string}>("select quota_camera_id camera from pdv_temporal_upload_reservations where session_id=$1",[sb])).rows[0]!.camera,cb);
 await db.query("insert into pdv_temporal_upload_reservations(organization_id,session_id,digest,byte_size,frames,quota_camera_id) select $1,gen_random_uuid(),repeat('a',64),case when i=205 then 2047000 else 2560000 end,'[]'::jsonb,$2 from generate_series(1,205) i",[org,cb]);
 assert.equal(await reserve(next),false,"combined and B quota saturated");
 await db.query("update pdv_temporal_camera_upload_grants set enabled=false where camera_id=$1",[cb]);
 assert.equal(await reserve(revoked),false,"revocation restores default ceiling");
 assert.equal(await reserve(id(30),1000,other),true,"other organization independent");
 await db.query("update pdv_temporal_gates set enabled=false where organization_id=$1",[other]);
 assert.equal(await reserve(id(31),1000,other),false,"global gate preserved");
 const p=await db.query<{anon:boolean;auth:boolean;rpc:boolean}>("select has_table_privilege('anon','pdv_temporal_camera_upload_grants','select') anon,has_table_privilege('authenticated','pdv_temporal_camera_upload_grants','insert') auth,has_function_privilege('authenticated','pdv_temporal_reserve_upload(uuid,uuid,text,bigint,jsonb)','execute') rpc");
 assert.deepEqual(p.rows[0],{anon:false,auth:false,rpc:false});
 }finally{await db.close();}
});

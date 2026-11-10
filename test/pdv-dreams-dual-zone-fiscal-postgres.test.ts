import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
const sql=readFileSync("supabase/migrations/20261030224000_pdv_dreams_dual_terminal_fiscal_sync.sql","utf8")+"\n"+readFileSync("supabase/migrations/20261110230000_pdv_fiscal_independent_of_entry_camera.sql","utf8");
const org="00000000-0000-4000-8000-000000000001";
const cam="00000000-0000-4000-8000-000000000002";
const profile="00000000-0000-4000-8000-000000000003";
const zoneR="00000000-0000-4000-8000-000000000004";
const zoneL="00000000-0000-4000-8000-000000000005";
const termR="FC77706E2048",termL="8CFE728B0857";
async function setup(){
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table pdv_legal_camera_bindings(
  id uuid primary key default gen_random_uuid(),organization_id uuid,camera_id uuid,
  zone_id uuid,branch_code text,terminal_id text,status text,
  constraint pdv_legal_camera_bindings_organization_id_camera_id_key unique(organization_id,camera_id)
 );
 create unique index pdv_legal_one_camera_per_terminal on pdv_legal_camera_bindings(organization_id,branch_code,upper(terminal_id)) where status='draft';
 create table cameras(id uuid,organization_id uuid,pairing_status text,operational_access_enabled boolean,status text);
 create table camera_zones(id uuid,organization_id uuid,camera_profile_id uuid,zone_type text);
 create table camera_profiles(id uuid,organization_id uuid,camera_id uuid,is_active boolean);
 create table camera_entitlements(camera_id uuid,organization_id uuid,monitoring_allowed boolean,capture_ends_at timestamptz);
 create table pdv_legal_connections(organization_id uuid,status text);
 create table pdv_legal_read_budgets(organization_id uuid,enabled boolean);
 create table pdv_legal_sync_checkpoints(organization_id uuid,branch_code text,status text,activation_started_at timestamptz,
  updated_at timestamptz,primary key(organization_id,branch_code));
 `);
 await db.exec(sql);
 await db.query("insert into cameras values ($1,$2,'paired',true,'offline')",[cam,org]);
 await db.query("insert into camera_profiles values($1,$2,$3,true)",[profile,org,cam]);
 await db.query("insert into camera_zones values($1,$3,$4,'service'),($2,$3,$4,'service')",[zoneR,zoneL,org,profile]);
 await db.query("insert into camera_entitlements values($1,$2,true,null)",[cam,org]);
 await db.query("insert into pdv_legal_connections values($1,'paused')",[org]);
 await db.query("insert into pdv_legal_read_budgets values($1,true)",[org]);
 return db;
}
test("one camera has two unique service-zone terminal bindings and fiscal sync does not require RTMP",async()=>{
 const db=await setup();
 try{
  await db.query("insert into pdv_legal_camera_bindings(organization_id,camera_id,zone_id,branch_code,terminal_id,status) values($1,$2,$3,'37766',$4,'draft'),($1,$2,$5,'37766',$6,'draft')",[org,cam,zoneR,termR,zoneL,termL]);
  assert.equal((await db.query<{n:number}>("select count(*)::int n from pdv_legal_camera_bindings")).rows[0]!.n,2);
  const active=await db.query<{started:string|null}>("select public.pdv_legal_begin_fiscal_sync($1,'37766') started",[org]);
  assert.ok(active.rows[0]!.started,"The fiscal-only checkpoint must activate with the camera offline");
  const status=await db.query<{status:string;activation_started_at:string|null}>("select status,activation_started_at from pdv_legal_sync_checkpoints");
  assert.equal(status.rows[0]!.status,"enabled");
  assert.ok(status.rows[0]!.activation_started_at);
  await assert.rejects(()=>db.query("insert into pdv_legal_camera_bindings(organization_id,camera_id,zone_id,branch_code,terminal_id,status) values($1,$2,$3,'37766','001122334455','draft')",[org,cam,zoneR]));
  await assert.rejects(()=>db.query("insert into pdv_legal_camera_bindings(organization_id,camera_id,zone_id,branch_code,terminal_id,status) values($1,$2,'00000000-0000-4000-8000-000000000009','37766',$3,'draft')",[org,cam,termR]));
 } finally {await db.close();}
});
test("revoked read budget or ignore zones cannot start fiscal sync",async()=>{
 for(const sqlUpdate of [
  "update pdv_legal_read_budgets set enabled=false",
  "update camera_zones set zone_type='ignore'"
 ]){
  const db=await setup();
  try{
   await db.query("insert into pdv_legal_camera_bindings(organization_id,camera_id,zone_id,branch_code,terminal_id,status) values($1,$2,$3,'37766',$4,'draft')",[org,cam,zoneR,termR]);
   await db.exec(sqlUpdate);
   const r=await db.query<{started:string|null}>("select public.pdv_legal_begin_fiscal_sync($1,'37766') started",[org]);
   assert.equal(r.rows[0]!.started,null);
  }finally{await db.close();}
 }
});

test("fiscal-only sync permits an authorized checkout camera without entrance/exit designation",async()=>{
 const db=await setup();
 try{
  await db.query("insert into pdv_legal_camera_bindings(organization_id,camera_id,zone_id,branch_code,terminal_id,status) values($1,$2,$3,'37766',$4,'draft')",[org,cam,zoneR,termR]);
  await db.exec("update cameras set operational_access_enabled=false");
  const r=await db.query<{started:string|null}>("select public.pdv_legal_begin_fiscal_sync($1,'37766') started",[org]);
  assert.ok(r.rows[0]!.started);
 }finally{await db.close();}
});

import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {makeVisualCalibration} from "../src/pdv-legal/visual-calibration";
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002",asset="00000000-0000-4000-8000-000000000003",cal="00000000-0000-4000-8000-000000000004";
test("fatos começam OFF; aprovação não substitui hash, retenção ou revogação",async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table organizations(id uuid primary key);create table cameras(id uuid primary key,organization_id uuid);
 create table camera_profiles(id uuid primary key,organization_id uuid,camera_id uuid,is_active boolean);
 create table camera_zones(id uuid primary key,organization_id uuid,camera_profile_id uuid,polygon jsonb);
 create table pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,status text);
 create table pdv_visual_pilot_gates(organization_id uuid primary key,enabled boolean);
 create table storage_assets(id uuid primary key,organization_id uuid,camera_id uuid,kind text,status text,deleted_at timestamptz,expires_at timestamptz,content_sha256 text);`);
 await db.exec(readFileSync("supabase/migrations/20261028013121_pdv_visual_calibration_off.sql","utf8"));
 await db.query("insert into organizations values($1),($2)",[id,other]);await db.query("insert into cameras values($1,$1)",[id]);await db.query("insert into camera_profiles values($1,$1,$1,true)",[id]);await db.query("insert into camera_zones values($1,$1,$1,'[{\"x\":0,\"y\":0},{\"x\":1,\"y\":0},{\"x\":1,\"y\":1}]'::jsonb)",[id]);
 await db.query("insert into pdv_legal_camera_bindings values($1,$1,$1,'37766','8CFE728B0857','draft')",[id]);await db.query("insert into pdv_visual_pilot_gates values($1,true)",[id]);
 await db.query("insert into storage_assets values($1,$2,$2,'preserved_clip','ready',null,now()+interval '1 day',$3)",[asset,id,"a".repeat(64)]);
 await db.query("insert into pdv_visual_calibrations(id,organization_id,camera_id,zone_id,profile_id,zone_polygon,branch_code,terminal_id,measured_at,clock_offset_seconds,uncertainty_ms,direction) values($1,$2,$2,$2,$2,'[{\"x\":0,\"y\":0},{\"x\":1,\"y\":0},{\"x\":1,\"y\":1}]'::jsonb,'37766','8CFE728B0857',now(),0,100,'left-to-right')",[cal,id]);
 await db.query("insert into pdv_visual_evidence_timings(organization_id,calibration_id,asset_id,sha256,first_frame_at) values($1,$2,$3,$4,now())",[id,cal,asset,"a".repeat(64)]);
 const load=async(org=id)=>(await db.query<{v:unknown}>("select pdv_visual_load_calibration($1,$2,$2,'37766','8CFE728B0857',$3::uuid[]) v",[org,id,[asset]])).rows[0]!.v;
 assert.equal(await load(),null);
 await db.query("update pdv_visual_calibrations set approved=true,approval_reference='measured-ref'");await db.query("update pdv_visual_evidence_timings set approved=true,approval_reference='video-ref'");assert.ok(await load());assert.equal(await load(other),null);
 await db.query("update camera_zones set polygon='[]'::jsonb");assert.equal(await load(),null);
 await db.query("update camera_zones set polygon=(select zone_polygon from pdv_visual_calibrations limit 1)");
 await db.query("update storage_assets set content_sha256=$1",["b".repeat(64)]);assert.equal(await load(),null);await db.query("update storage_assets set content_sha256=$1",["a".repeat(64)]);
 await db.query("update pdv_visual_evidence_timings set revoked_at=now()");assert.equal(await load(),null);await db.query("update pdv_visual_evidence_timings set revoked_at=null");
 await db.query("update pdv_visual_calibrations set measured_at=now()-interval '25 hours'");assert.equal(await load(),null);await db.query("update pdv_visual_calibrations set measured_at=now()");
 await db.query("update pdv_visual_calibrations set revoked_at=now()");assert.equal(await load(),null);
 const grants=(await db.query<{ok:boolean}>("select has_function_privilege('authenticated','pdv_visual_load_calibration(uuid,uuid,uuid,text,text,uuid[])','EXECUTE') ok")).rows[0]!.ok;assert.equal(grants,false);
 }finally{await db.close();}
});
test("adaptador exige conjunto exato de evidências",async()=>{
 const value={calibration:{source:"measured",measuredAt:"2026-10-27T12:00:00Z",clockOffsetSeconds:0,uncertaintyMs:100},direction:"left-to-right",clipTimings:[{assetId:other,sha256:"a".repeat(64),clipStartedAt:"2026-10-27T12:00:00Z",source:"observed_calibrated_pts"}]};
 const loader=makeVisualCalibration(async()=>({data:value,error:null}),id);await assert.rejects(()=>loader.load(id,id,"37766","8CFE728B0857",[asset]),/response_invalid/);
});

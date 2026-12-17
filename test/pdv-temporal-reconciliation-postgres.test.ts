import { readLegacyPdvSql } from "./support/pdv-legacy-sql";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {temporalVisualDigest} from "../src/pdv-legal/temporal-session-executor";
import {parseTemporalZone} from "../src/pdv-legal/temporal-zone";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
test("reconciliation snapshots are private, idempotent and fence concurrent source changes",async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(bucket_id text);alter table storage.objects enable row level security;
 create table organizations(id uuid primary key);create table cameras(id uuid primary key,organization_id uuid);create table camera_profiles(id uuid primary key,organization_id uuid,camera_id uuid,is_active boolean);create table camera_zones(id uuid primary key,organization_id uuid,camera_profile_id uuid,polygon jsonb);create table pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,status text);create table pdv_visual_pilot_gates(organization_id uuid,enabled boolean);create table storage_assets(id uuid primary key,organization_id uuid,camera_id uuid,kind text,status text,deleted_at timestamptz,expires_at timestamptz,content_sha256 text);`);
 await db.exec(readFileSync("supabase/migrations/20261016020000_pdv_legal_minimal_storage_off.sql","utf8"));
 for (const name of [
  "20261028013121_pdv_visual_calibration_off.sql",
  "20261028134816_pdv_temporal_sessions_off.sql",
  "20261028190243_pdv_temporal_reconciliation_off.sql",
 ] as const) await db.exec(readLegacyPdvSql(name));
 const polygon=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],zone=parseTemporalZone(id(4),id(5),polygon);
 const sequence={version:1,organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(5),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2026-10-28T12:00:00Z",endedAt:"2026-10-28T12:00:01Z",clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:1000},frames:[{evidenceId:id(10),sequence:0,offsetMs:0},{evidenceId:id(11),sequence:1,offsetMs:1000}]};
 const digest=temporalVisualDigest(sequence),frames=sequence.frames.map(f=>({evidenceId:f.evidenceId,sha256:"a".repeat(64)})),visual={version:1,digest,sequence,zoneContext:zone.context,analysis:{}};
 await db.query("insert into organizations values($1)",[id(1)]);await db.query("insert into cameras values($1,$2)",[id(2),id(1)]);await db.query("insert into camera_profiles values($1,$2,$3,true)",[id(4),id(1),id(2)]);await db.query("insert into camera_zones values($1,$2,$3,$4)",[id(5),id(1),id(4),JSON.stringify(polygon)]);await db.query("insert into pdv_temporal_gates values($1,false)",[id(1)]);
 await db.query("insert into pdv_temporal_sessions(organization_id,session_id,camera_id,digest,sequence,frames,state,visual) values($1,$2,$3,$4,$5,$6,'done',$7)",[id(1),id(3),id(2),digest,JSON.stringify(sequence),JSON.stringify(frames),JSON.stringify(visual)]);
 const load=()=>db.query<{data:any}>("select pdv_temporal_load_reconciliation($1,$2) data",[id(1),id(3)]);
 assert.equal((await load()).rows[0]!.data,null);await db.query("update pdv_temporal_gates set enabled=true");
 const a=(await load()).rows[0]!.data;assert.ok(a.fingerprint);assert.equal(a.context.timing,null);assert.deepEqual(a.context.sales,[]);
 const result={version:1,sessionId:id(3),visualDigest:digest,status:"inconclusive",reason:"clock_unverified",candidateSaleKey:null,registeredUnits:null,observedUnits:null,difference:null,checkedAt:new Date().toISOString(),partialTrackCount:0,citedMovementCount:0};
 const commit=(fingerprint:string,body:unknown=result)=>db.query<{ok:boolean}>("select pdv_temporal_commit_reconciliation($1,$2,$3,$4) ok",[id(1),id(3),fingerprint,JSON.stringify(body)]);
 assert.equal((await commit(a.fingerprint)).rows[0]!.ok,true);assert.equal((await commit(a.fingerprint)).rows[0]!.ok,true);
 assert.equal((await db.query<{n:number}>("select count(*)::int n from pdv_temporal_reconciliations")).rows[0]!.n,1);
 assert.equal((await commit(a.fingerprint,{...result,status:"matched"})).rows[0]!.ok,false);
 assert.equal((await commit(a.fingerprint,{...result,sessionId:id(99)})).rows[0]!.ok,false);
 await db.query("insert into pdv_visual_calibrations(id,organization_id,camera_id,zone_id,profile_id,zone_polygon,branch_code,terminal_id,measured_at,clock_offset_seconds,uncertainty_ms,direction) values($1,$2,$3,$4,$5,$6,'37766','8CFE728B0857',now(),0,50,'left-to-right')",[id(6),id(1),id(2),id(5),id(4),JSON.stringify(polygon)]);
 await db.query("insert into pdv_temporal_timing_proofs(id,organization_id,session_id,digest,calibration_id,zone_context,first_frame_at,frame_timings,uncertainty_ms) values($1,$2,$3,$4,$5,$6,now(),$7,50)",[id(7),id(1),id(3),digest,id(6),JSON.stringify(zone.context),JSON.stringify(frames)]);
 // Neither an unapproved timing candidate nor its unapproved calibration grants a clock.
 assert.equal((await load()).rows[0]!.data.context.timing,null);
 await db.query("update pdv_temporal_timing_proofs set approved=true,approval_reference='test-only:approved'");
 const b=(await load()).rows[0]!.data;assert.notEqual(b.fingerprint,a.fingerprint);assert.equal((await commit(a.fingerprint)).rows[0]!.ok,false);
 assert.equal((await commit(b.fingerprint)).rows[0]!.ok,true);
 // A sale edit during computation invalidates the snapshot at commit.
 await db.query("insert into pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id,opened_at,received_at,registered_units,cancelled_units) values($1,'37766','8CFE728B0857','one',now(),now(),1,0)",[id(1)]);
 assert.equal((await commit(b.fingerprint)).rows[0]!.ok,false);
 const c=(await load()).rows[0]!.data;assert.equal(c.context.sales.length,1);assert.equal((await commit(c.fingerprint)).rows[0]!.ok,true);
 await db.query("update camera_zones set polygon=$1",[JSON.stringify([{x:0,y:0},{x:.5,y:0},{x:0,y:.5}])]);assert.equal((await commit(c.fingerprint)).rows[0]!.ok,false);
 const privileges=(await db.query<{read:boolean;exec:boolean}>("select has_table_privilege('authenticated','pdv_temporal_timing_proofs','select') read,has_function_privilege('anon','pdv_temporal_load_reconciliation(uuid,uuid)','execute') exec")).rows[0];assert.deepEqual(privileges,{read:false,exec:false});
 }finally{await db.close();}
});

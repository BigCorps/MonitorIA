import test from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";

import {canonicalDefinitions,seed,fixture,pilotMigration,worker,gallery,sha,q,json,id,poly} from "./fixtures/phase2d-shadow-canonical-harness";

test("2D canonical candidate: historical association, canonical entitlement and all three transitions in disposable PostgreSQL engine",{timeout:60000},async()=>{
 const db=new PGlite();try{
  const f=seed();await db.exec(fixture("phase2d-shadow-canonical-schema.sql")+canonicalDefinitions()+pilotMigration());
  // Match psql auto-commit: ensure fixture timestamps remain valid between statements.
  for(const statement of f.sql.split(";"))if(statement.trim())await db.exec(statement+";");
  await db.exec("SET ROLE service_role");
  const snapshot=async()=> (await db.query<{s:Record<string,unknown>|null}>("select private.phase2d_shadow_candidate_snapshot("+q(f.clip)+") as s")).rows[0]!.s;
  const initial=await snapshot();assert.ok(initial);await db.exec("RESET ROLE");
  assert.equal(initial.anchorZoneId,f.anchor);assert.equal(initial.effectiveZoneId,f.active);assert.equal(initial.analysisZoneId,f.analysis);
  const window=new Date(Date.now()+600000).toISOString();
  await db.exec("INSERT INTO public.phase2d_shadow_candidate_job(id,clip_id,worker_fingerprint,expected_snapshot,not_before,expires_at) VALUES("+[q(f.job),q(f.clip),q(worker),json(initial),"now()-interval '1 minute'",q(window)].join(",")+");");
  const original=await db.query("select to_jsonb(c) from pdv_sale_clips c");
  const call=async(action:string,request:string,lease:string,args:{until?:string;manifest?:unknown;video?:string;size?:number;snapshot?:unknown;requestDeadline?:string}={})=>{
   await db.exec("SET ROLE service_role");
   try{const result=await db.query<{r:Record<string,unknown>|null}>("select public.phase2d_shadow_candidate_transition("+[
    q(action),q(f.job),q(worker),q(request),q(lease),q(args.requestDeadline??new Date(Date.now()+25000).toISOString()),q(window),json(args.snapshot??initial),
    args.until?q(args.until):"NULL",args.manifest?json(args.manifest):"NULL",args.video?q(args.video):"NULL",args.size??"NULL"].join(",")+") as r");
   return result.rows[0]!.r;}finally{await db.exec("RESET ROLE");}
  };
  const mutations=[
   ["UPDATE storage.buckets SET public=true","UPDATE storage.buckets SET public=false"],
   ["UPDATE storage.objects SET metadata=metadata||"+json({size:12001}),"UPDATE storage.objects SET metadata=metadata||"+json({size:12000})],
   ["UPDATE storage.objects SET updated_at=now()-interval '3 hours 30 min'","UPDATE storage.objects SET updated_at="+q(String(initial.objectUpdatedAt))],
   ["UPDATE storage.objects SET updated_at=now()","UPDATE storage.objects SET updated_at="+q(String(initial.objectUpdatedAt))],
   ["UPDATE pdv_temporal_gates SET enabled=false","UPDATE pdv_temporal_gates SET enabled=true"],
   ["UPDATE agent_pdv_modules SET paused=true","UPDATE agent_pdv_modules SET paused=false"],
   ["UPDATE agents SET status='disabled'","UPDATE agents SET status='online'"],
   ["UPDATE agent_cameras SET enabled=false","UPDATE agent_cameras SET enabled=true"],
   ["UPDATE cameras SET pairing_status='unpaired'","UPDATE cameras SET pairing_status='paired'"],
   ["UPDATE agent_pdv_modules SET provider='onii'","UPDATE agent_pdv_modules SET provider='syndata'"],
   ["UPDATE camera_subscriptions SET status='suspended'","UPDATE camera_subscriptions SET status='active'"],
   ["UPDATE billing_accounts SET entitlement_enforcement_enabled=false","UPDATE billing_accounts SET entitlement_enforcement_enabled=true"],
   ["UPDATE camera_plan_catalog SET clip_enabled=false","UPDATE camera_plan_catalog SET clip_enabled=true"],
   ["UPDATE agent_pdv_receipts SET receipt=receipt||'{\"isReversed\":true}'::jsonb","UPDATE agent_pdv_receipts SET receipt="+json(f.receipt)],
   ["UPDATE camera_zones SET name='other' WHERE id="+q(f.active),"UPDATE camera_zones SET name='checkout' WHERE id="+q(f.active)],
   ["INSERT INTO camera_zones VALUES("+[q(id()),q(f.o),q(f.activeP),q("checkout"),q("service"),json(poly)].join(",")+")","DELETE FROM camera_zones WHERE camera_profile_id="+q(f.activeP)+" AND id<>"+q(f.active)],
   ["INSERT INTO vip_project_cameras VALUES("+[q(f.ca),q(f.o),q(id()),q("active")].join(",")+")","DELETE FROM vip_project_cameras"],
  ];
  for(const [change,restore] of mutations){
   await db.exec(change!);assert.equal(await snapshot(),null,change);
   assert.equal(await call("claim",id(),id()),null,change);await db.exec(restore!);
   assert.deepEqual(await snapshot(),initial,restore);
  }
  await db.exec("UPDATE storage.objects SET version='synthetic-v2'");
  assert.ok(await snapshot());assert.equal(await call("claim",id(),id()),null);
  await db.exec("UPDATE storage.objects SET version='synthetic-v1'");
  await db.exec("UPDATE agent_pdv_receipts SET revision=2");
  assert.ok(await snapshot());assert.equal(await call("claim",id(),id()),null);
  await db.exec("UPDATE agent_pdv_receipts SET revision=1");
  const claimNonce=id(),lease=id(),until=new Date(Date.now()+45000).toISOString();
  assert.equal(await call("claim",id(),id(),{requestDeadline:new Date(Date.now()-1).toISOString()}),null);
  const grant=await call("claim",claimNonce,lease);assert.equal(grant?.state,"granted");assert.equal(grant?.clipId,f.clip);assert.equal(grant?.gallery,undefined);
  assert.equal(await call("claim",id(),id()),null);
  assert.equal(await call("complete",id(),lease,{manifest:gallery,video:sha,size:12000}),null);
  assert.equal(await call("seal",id(),lease,{until}),null);
  assert.equal(await call("seal",claimNonce,lease,{until:new Date(Date.now()+100000).toISOString()}),null);
  await db.exec("UPDATE pdv_temporal_gates SET enabled=false");
  assert.equal(await call("seal",claimNonce,lease,{until}),null);
  await db.exec("UPDATE pdv_temporal_gates SET enabled=true");
  assert.equal((await call("seal",claimNonce,lease,{until}))?.state,"delivered");
  assert.equal(await call("seal",claimNonce,lease,{until}),null);
  await db.exec("UPDATE agent_pdv_receipts SET revision=2");
  assert.equal(await call("complete",id(),lease,{manifest:gallery,video:sha,size:12000}),null);
  await db.exec("UPDATE agent_pdv_receipts SET revision=1");
  assert.equal(await call("complete",claimNonce,lease,{manifest:gallery,video:sha,size:12000}),null);
  assert.equal(await call("complete",id(),lease,{manifest:gallery,video:sha,size:12001}),null);
  assert.equal((await call("complete",id(),lease,{manifest:gallery,video:sha,size:12000}))?.state,"verified");
  assert.equal(await call("complete",id(),lease,{manifest:gallery,video:sha,size:12000}),null);
  assert.deepEqual(await db.query("select to_jsonb(c) from pdv_sale_clips c"),original);
  const acl=await db.query<{anon:boolean;auth:boolean;svc:boolean}>("SELECT has_function_privilege('anon','private.phase2d_shadow_candidate_snapshot(uuid)','EXECUTE') AS anon, has_table_privilege('authenticated','public.phase2d_shadow_candidate_job','SELECT') AS auth,has_function_privilege('service_role','private.phase2d_shadow_candidate_snapshot(uuid)','EXECUTE') AS svc");
  assert.deepEqual(acl.rows,[{anon:false,auth:false,svc:true}]);
  const minimal=await db.query("SELECT has_table_privilege('service_role','public.phase2d_shadow_candidate_job','INSERT') AS ins,has_table_privilege('service_role','public.phase2d_shadow_candidate_job','DELETE') AS del,has_table_privilege('service_role','public.phase2d_shadow_candidate_job','TRUNCATE') AS trunc,has_column_privilege('service_role','public.phase2d_shadow_candidate_job','expected_snapshot','UPDATE') AS scope,has_column_privilege('service_role','public.phase2d_shadow_candidate_job','state','UPDATE') AS state");
  assert.deepEqual(minimal.rows,[{ins:false,del:false,trunc:false,scope:false,state:true}]);
 }finally{await db.close();}
});

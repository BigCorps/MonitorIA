/** Candidate SQL test: uses disposable in-process Postgres, not Supabase production. */
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {loadFileReceiptProjectionPage} from "../src/pdv/file-receipt-read";
import {createCsvRpcRepository} from "../src/pdv/csv-daily-rpc-repository";
import {gatedFileUploadRepository} from "../src/pdv/file-upload-boundary";
import {importAuthorizedDailyCsv,type CsvImportContext} from "../src/pdv/csv-daily-ingestion";
const id=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope={actorId:id(1),organizationId:id(2),moduleId:id(3)};
const grant={branchCode:"A",terminalId:"1",cameraId:id(4),zoneId:id(5),siteId:id(6)};
const profile:CsvImportContext["profile"]={version:1,revision:1,organizationId:scope.organizationId,moduleId:scope.moduleId,delimiter:";",encoding:"UTF-8",headerRow:1,headers:["id","time","qty","status"],columns:{saleId:"id",closedAt:"time",quantity:"qty",status:"status"},dateFormat:"iso-offset",decimalSeparator:".",granularity:"sale",quantitySemantics:"net",cancellationQuantity:"verified-no-item-cancellations",statuses:[{value:"paid",state:"paid"},{value:"unpaid",state:"unpaid"}],bindings:[{branchCode:"A",terminalId:"1"}]};
const row=(n:number,qty=1,status="paid")=>[n,"2026-12-16T10:00:00-03:00",qty,status].join(";");
const file=(...rows:string[])=>new TextEncoder().encode(["id;time;qty;status",...rows].join("\n"));
test("staging SQL scopes grants, stores unpaid without payment, deduplicates and rejects a conflicting batch atomically",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
   create table public.organizations(id uuid primary key);
   create table public.organization_members(organization_id uuid,user_id uuid,role text,primary key(organization_id,user_id));
   create table public.sites(id uuid primary key,organization_id uuid);
   create table public.cameras(id uuid primary key,site_id uuid,organization_id uuid);
   create table public.camera_profiles(id uuid primary key,camera_id uuid,organization_id uuid,is_active boolean,reviewed_at timestamptz);
   create table public.camera_zones(id uuid primary key,camera_profile_id uuid,organization_id uuid,zone_type text);
   create table public.agent_pdv_modules(id uuid primary key,enabled boolean);
   create table public.agent_pdv_terminals(module_id uuid,camera_id uuid);
   grant select,update on all tables in schema public to service_role;`);
  await db.exec(readFileSync("docs/integration/sql/sales-file-staging-draft.sql","utf8"));
  await db.query("insert into organizations values($1),($2)",[scope.organizationId,id(9)]);
  await db.query("insert into organization_members values($1,$2,'owner'),($3,$4,'owner')",[scope.organizationId,scope.actorId,id(9),id(8)]);
  await db.query("insert into sites values($1,$2)",[grant.siteId,scope.organizationId]);
  await db.query("insert into cameras values($1,$2,$3)",[grant.cameraId,grant.siteId,scope.organizationId]);
  await db.query("insert into camera_profiles values($1,$2,$3,true,now())",[id(7),grant.cameraId,scope.organizationId]);
  await db.query("insert into camera_zones values($1,$2,$3,'service'),($4,$2,$3,'service')",[grant.zoneId,id(7),scope.organizationId,id(12)]);
  await db.query("insert into sales_file_modules(id,organization_id,enabled,paused,approved,profile,grants) values($1,$2,true,false,true,$3::jsonb,$4::jsonb)",[scope.moduleId,scope.organizationId,JSON.stringify(profile),JSON.stringify([grant])]);
  const privileges=(await db.query<{anon:boolean;authenticated:boolean;rls:boolean}>("select has_function_privilege('anon','public.sales_file_commit_batch(uuid,uuid,uuid,bigint,bigint,jsonb)','execute') anon,has_table_privilege('authenticated','public.sales_file_receipts','select') authenticated,(select bool_and(relrowsecurity) from pg_class where oid in ('sales_file_receipts'::regclass,'sales_file_modules'::regclass)) rls")).rows[0];
  assert.deepEqual(privileges,{anon:false,authenticated:false,rls:true});
  const readPrivileges=(await db.query<{anon:boolean;authenticated:boolean;service:boolean}>(
   "select has_function_privilege('anon','public.sales_file_list_receipts(uuid,uuid,uuid,timestamptz,timestamptz,integer,timestamptz,text)','execute') anon,"+
   "has_function_privilege('authenticated','public.sales_file_list_receipts(uuid,uuid,uuid,timestamptz,timestamptz,integer,timestamptz,text)','execute') authenticated,"+
   "has_function_privilege('service_role','public.sales_file_list_receipts(uuid,uuid,uuid,timestamptz,timestamptz,integer,timestamptz,text)','execute') service")).rows[0];
  assert.deepEqual(readPrivileges,{anon:false,authenticated:false,service:true});
  await db.exec("set role service_role");
  const repo=createCsvRpcRepository(async(name,args)=>{try{
   const params=name==="sales_file_load_context"?[args.p_actor,args.p_org,args.p_module]:[args.p_actor,args.p_org,args.p_module,args.p_module_revision,args.p_profile_revision,JSON.stringify(args.p_receipts)];
   const sql=name==="sales_file_load_context"?"select public.sales_file_load_context($1,$2,$3) data":"select public.sales_file_commit_batch($1,$2,$3,$4,$5,$6::jsonb) data";
   return {data:(await db.query<{data:unknown}>(sql,params)).rows[0].data,error:null};
  }catch(error){return {data:null,error};}});
  await assert.rejects(importAuthorizedDailyCsv(file(row(1)),{...scope,actorId:id(8)},repo));
  const original=file(row(1),row(2,1,"unpaid"));
  assert.equal((await repo.loadAuthorizedContext(scope))?.dailyUploadReady,false);
  await assert.rejects(importAuthorizedDailyCsv(original,scope,gatedFileUploadRepository(repo,"csv")),/not_authorized/);
  await db.query("update sales_file_modules set daily_upload_ready=true,revision=2 where id=$1",[scope.moduleId]);
  assert.equal((await repo.loadAuthorizedContext(scope))?.dailyUploadReady,true);
  assert.equal((await importAuthorizedDailyCsv(original,scope,gatedFileUploadRepository(repo,"csv"))).inserted,2);
  assert.equal((await importAuthorizedDailyCsv(original,scope,gatedFileUploadRepository(repo,"csv"))).duplicates,2);
  const conflict=await importAuthorizedDailyCsv(file(row(1,9),row(3)),scope,repo);assert.equal(conflict.conflicts,1);assert.equal(conflict.blocked,1);
  assert.equal((await db.query<{n:number}>("select count(*)::int n from sales_file_receipts")).rows[0].n,2);
  assert.equal((await db.query<{paid:string|null}>("select receipt->>'receivedAt' paid from sales_file_receipts where state='unpaid'")).rows[0].paid,null);
  // Exercise the real SQL read and projection on the same committed rows:
  // keyset cursor advances over a paid and non-paid row at identical times.
  const projectionRpc:Parameters<typeof loadFileReceiptProjectionPage>[1]=async(_name,args)=>{try{
    const q=await db.query<{data:unknown}>("select public.sales_file_list_receipts($1,$2,$3,$4,$5,$6,$7,$8) data",
     [args.p_actor,args.p_org,args.p_module,args.p_from,args.p_to,args.p_limit,args.p_before_at,args.p_before_id]);
    return {data:q.rows[0].data,error:null};
   }catch(error){return {data:null,error};}};
  const input={...scope,from:"2026-12-16T00:00:00Z",to:"2026-12-17T00:00:00Z",limit:1};
  assert.equal(await loadFileReceiptProjectionPage({...input,actorId:id(8)},projectionRpc),null);
  const empty=await loadFileReceiptProjectionPage({...input,from:"2026-12-17T00:00:00Z",to:"2026-12-18T00:00:00Z"},projectionRpc);
  assert.deepEqual(empty,{sales:[],nonPaymentReview:[],nextCursor:null});
  const invalidLimit=await projectionRpc("sales_file_list_receipts",{p_actor:scope.actorId,p_org:scope.organizationId,p_module:scope.moduleId,
   p_from:input.from,p_to:input.to,p_limit:201,p_before_at:null,p_before_id:null});
  assert.ok(invalidLimit.error);
  const page=await loadFileReceiptProjectionPage(input,projectionRpc);assert.ok(page?.nextCursor);
  const second=await loadFileReceiptProjectionPage({...input,before:page.nextCursor},projectionRpc);assert.ok(second);
  assert.equal(second.nextCursor,null);
  assert.equal(page.sales.length+second.sales.length,1);
  assert.equal(page.nonPaymentReview.length+second.nonPaymentReview.length,1);
  assert.equal([...page.sales,...second.sales][0].sale.registeredUnits,"1.000");
  // Revoking the customer upload gate between admission and commit changes
  // revision; the stale batch cannot insert even if the internal staging
  // module itself remains authorized.
  const gated=gatedFileUploadRepository(repo,"csv");
  await assert.rejects(importAuthorizedDailyCsv(file(row(3)),scope,{...gated,commitIfCurrent:async batch=>{
   await db.query("update sales_file_modules set daily_upload_ready=false,revision=3 where id=$1",[scope.moduleId]);
   return gated.commitIfCurrent(batch);
  }}),/file_import_commit_unavailable/);
  assert.equal((await db.query<{n:number}>("select count(*)::int n from sales_file_receipts")).rows[0].n,2);
  const afterRevocation=await loadFileReceiptProjectionPage(input,projectionRpc);
  assert.ok(afterRevocation);assert.equal(afterRevocation.sales.length+afterRevocation.nonPaymentReview.length,1);
  assert.equal([...afterRevocation.sales,...afterRevocation.nonPaymentReview][0].ref.moduleRevision,2);
  await db.query("update sales_file_modules set paused=true,daily_upload_ready=false,revision=4 where id=$1",[scope.moduleId]);
  await assert.rejects(importAuthorizedDailyCsv(file(row(3)),scope,repo));
  assert.equal(await loadFileReceiptProjectionPage(input,projectionRpc),null);
  await db.query("update sales_file_modules set paused=false,revision=5 where id=$1",[scope.moduleId]);
  assert.ok(await loadFileReceiptProjectionPage(input,projectionRpc));
  // A profile-format revision may change without reassigning the historical
  // terminal. Fiscal identities remain stable; the old receipt isn't rewritten.
  await db.query("update sales_file_modules set revision=6,profile=jsonb_set(profile,'{revision}','2') where id=$1",[scope.moduleId]);
  const resumed=await loadFileReceiptProjectionPage(input,projectionRpc);
  assert.ok(resumed);assert.equal([...resumed.sales,...resumed.nonPaymentReview][0].ref.profileRevision,1);
  // Change the exact current zone to another real, reviewed service zone.
  await db.query("update sales_file_modules set revision=7,grants=$2::jsonb where id=$1",[scope.moduleId,JSON.stringify([{...grant,zoneId:id(12)}])]);
  assert.ok(await repo.loadAuthorizedContext(scope));
  await assert.rejects(loadFileReceiptProjectionPage(input,projectionRpc),/file_projection_unavailable/);
  // Immutable snapshots must not be editable by the service role.
  await assert.rejects(db.query("update sales_file_module_revisions set approved=false where module_id=$1",[scope.moduleId]));
  await assert.rejects(db.query("delete from sales_file_module_revisions where module_id=$1",[scope.moduleId]));
  await assert.rejects(db.query("delete from sales_file_modules where id=$1",[scope.moduleId]));
  await assert.rejects(db.query("insert into sales_file_module_revisions(module_id,organization_id,module_revision,profile_revision,enabled,paused,approved,grants) values($1,$2,100,2,true,false,true,$3::jsonb)",[scope.moduleId,scope.organizationId,JSON.stringify([grant])]));
  const snapshots=(await db.query<{n:number}>("select count(*)::int n from sales_file_module_revisions where module_id=$1",[scope.moduleId])).rows[0].n;
  assert.equal(snapshots,7);
  const protections=(await db.query<{anon:boolean;authenticated:boolean;rls:boolean;service_update:boolean;service_insert:boolean;service_delete_module:boolean}>(
   "select has_table_privilege('anon','public.sales_file_module_revisions','select') anon,has_table_privilege('authenticated','public.sales_file_module_revisions','select') authenticated,(select relrowsecurity from pg_class where oid='sales_file_module_revisions'::regclass) rls,has_table_privilege('service_role','public.sales_file_module_revisions','update') service_update,has_table_privilege('service_role','public.sales_file_module_revisions','insert') service_insert,has_table_privilege('service_role','public.sales_file_modules','delete') service_delete_module")).rows[0];
  assert.deepEqual(protections,{anon:false,authenticated:false,rls:true,service_update:false,service_insert:false,service_delete_module:false});
  await db.exec("reset role");
 }finally{await db.close();}
});

import {normalizeOniiDailyRows} from "../src/pdv/onii-daily-snapshot";
test("Onii source SQL is isolated, append-only, replay-safe and rejects changed/incomplete snapshots",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
   create table public.organizations(id uuid primary key);
   create table public.organization_members(organization_id uuid,user_id uuid,role text,primary key(organization_id,user_id));
   create table public.sites(id uuid primary key,organization_id uuid);
   create table public.cameras(id uuid primary key,site_id uuid,organization_id uuid);
   create table public.camera_profiles(id uuid primary key,camera_id uuid,organization_id uuid,is_active boolean,reviewed_at timestamptz);
   create table public.camera_zones(id uuid primary key,camera_profile_id uuid,organization_id uuid,zone_type text);
   create table public.agent_pdv_modules(id uuid primary key,enabled boolean);
   create table public.agent_pdv_terminals(module_id uuid,camera_id uuid);
   grant select,update on all tables in schema public to service_role;`);
  await db.exec(readFileSync("docs/integration/sql/sales-file-staging-draft.sql","utf8"));
  await db.exec(readFileSync("docs/integration/sql/onii-source-staging-draft.sql","utf8"));
  const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd","Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção"];
  const p={organizationId:scope.organizationId,moduleId:scope.moduleId,branchCode:"A",terminalId:"1",exportStore:"Loja A",headers,sourceFormat:"onii_daily_v1",fileFormat:"xlsx",version:1,revision:1};
  const line=(n:number,state="Sucesso")=>["2026-12-17 23:59:59.152",String(n),state,"Loja A","Produto","001","1","2","2","2","2","0","2","pix","0","",""];
  const snap=(...lines:string[][])=>normalizeOniiDailyRows([headers,...lines],p);
  await db.query("insert into organizations values($1),($2)",[scope.organizationId,id(9)]);
  await db.query("insert into organization_members values($1,$2,'owner'),($3,$4,'owner')",[scope.organizationId,scope.actorId,id(9),id(8)]);
  await db.query("insert into sites values($1,$2)",[grant.siteId,scope.organizationId]);
  await db.query("insert into cameras values($1,$2,$3)",[grant.cameraId,grant.siteId,scope.organizationId]);
  await db.query("insert into camera_profiles values($1,$2,$3,true,now())",[id(7),grant.cameraId,scope.organizationId]);
  await db.query("insert into camera_zones values($1,$2,$3,'service')",[grant.zoneId,id(7),scope.organizationId]);
  await db.query("insert into sales_file_modules(id,organization_id,enabled,paused,approved,profile,grants) values($1,$2,true,false,true,$3::jsonb,$4::jsonb)",[scope.moduleId,scope.organizationId,JSON.stringify(p),JSON.stringify([grant])]);
  const priv=(await db.query("select has_table_privilege('authenticated','sales_file_source_receipts','select') customer_read,has_function_privilege('anon','sales_file_commit_onii_snapshot(uuid,uuid,uuid,bigint,bigint,jsonb,jsonb)','execute') anon_write,has_table_privilege('service_role','sales_file_source_receipts','update') overwrite")).rows[0];
  assert.deepEqual(priv,{customer_read:false,anon_write:false,overwrite:false});
  await db.exec("set role service_role");
  const commit=async(snapshot:ReturnType<typeof snap>,rev=2,actor=scope.actorId,binding=grant)=>(await db.query<{data:unknown}>("select public.sales_file_commit_onii_snapshot($1,$2,$3,$4,1,$5::jsonb,$6::jsonb) data",[actor,scope.organizationId,scope.moduleId,rev,JSON.stringify(binding),JSON.stringify(snapshot)])).rows[0].data;
  const first=snap(line(1),line(2,"Cancelada"));
  await assert.rejects(commit(first,1),/file_import_stale_scope/);
  await db.query("update sales_file_modules set daily_upload_ready=true,revision=2 where id=$1",[scope.moduleId]);
  await assert.rejects(commit(first,2,id(8)),/file_import_stale_scope/);
  await assert.rejects(commit(first,2,scope.actorId,{...grant,cameraId:id(10)}),/file_import_stale_scope/);
  await assert.rejects(db.query("select public.sales_file_commit_batch($1,$2,$3,2,1,'[]'::jsonb)",[scope.actorId,scope.organizationId,scope.moduleId]),/invalid_file_batch/);
  assert.deepEqual(await commit(first),{inserted:2,duplicates:0,conflicts:0,missing:0,blocked:0});
  assert.deepEqual(await commit(first),{inserted:0,duplicates:2,conflicts:0,missing:0,blocked:0});
  assert.deepEqual(await commit(snap(line(1),line(3))),{inserted:0,duplicates:1,conflicts:0,missing:1,blocked:1});
  assert.deepEqual(await commit(snap(line(1,"Recusada"),line(2,"Cancelada"),line(3))),{inserted:0,duplicates:1,conflicts:1,missing:0,blocked:1});
  assert.deepEqual(await commit(snap(line(1),line(2,"Cancelada"),line(3))),{inserted:1,duplicates:2,conflicts:0,missing:0,blocked:0});
  assert.equal((await db.query<{n:number}>("select count(*)::int n from sales_file_receipts")).rows[0].n,0);
  assert.equal((await db.query<{n:number}>("select count(*)::int n from sales_file_source_receipts")).rows[0].n,3);
  await assert.rejects(db.query("delete from sales_file_source_receipts"));
  await db.query("update sales_file_modules set daily_upload_ready=false,revision=3 where id=$1",[scope.moduleId]);
  await assert.rejects(commit(first),/file_import_stale_scope/);
 }finally{await db.close();}
});

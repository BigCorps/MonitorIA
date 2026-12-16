/** Candidate SQL test: uses disposable in-process Postgres, not Supabase production. */
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {createCsvRpcRepository} from "../src/pdv/csv-daily-rpc-repository";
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
  await db.query("insert into camera_zones values($1,$2,$3,'service')",[grant.zoneId,id(7),scope.organizationId]);
  await db.query("insert into sales_file_modules(id,organization_id,enabled,paused,approved,profile,grants) values($1,$2,true,false,true,$3::jsonb,$4::jsonb)",[scope.moduleId,scope.organizationId,JSON.stringify(profile),JSON.stringify([grant])]);
  const privileges=(await db.query<{anon:boolean;authenticated:boolean;rls:boolean}>("select has_function_privilege('anon','public.sales_file_commit_batch(uuid,uuid,uuid,bigint,bigint,jsonb)','execute') anon,has_table_privilege('authenticated','public.sales_file_receipts','select') authenticated,(select bool_and(relrowsecurity) from pg_class where oid in ('sales_file_receipts'::regclass,'sales_file_modules'::regclass)) rls")).rows[0];
  assert.deepEqual(privileges,{anon:false,authenticated:false,rls:true});
  await db.exec("set role service_role");
  const repo=createCsvRpcRepository(async(name,args)=>{try{
   const params=name==="sales_file_load_context"?[args.p_actor,args.p_org,args.p_module]:[args.p_actor,args.p_org,args.p_module,args.p_module_revision,args.p_profile_revision,JSON.stringify(args.p_receipts)];
   const sql=name==="sales_file_load_context"?"select public.sales_file_load_context($1,$2,$3) data":"select public.sales_file_commit_batch($1,$2,$3,$4,$5,$6::jsonb) data";
   return {data:(await db.query<{data:unknown}>(sql,params)).rows[0].data,error:null};
  }catch(error){return {data:null,error};}});
  await assert.rejects(importAuthorizedDailyCsv(file(row(1)),{...scope,actorId:id(8)},repo));
  const original=file(row(1),row(2,1,"unpaid"));
  assert.equal((await importAuthorizedDailyCsv(original,scope,repo)).inserted,2);
  assert.equal((await importAuthorizedDailyCsv(original,scope,repo)).duplicates,2);
  const conflict=await importAuthorizedDailyCsv(file(row(1,9),row(3)),scope,repo);assert.equal(conflict.conflicts,1);assert.equal(conflict.blocked,1);
  assert.equal((await db.query<{n:number}>("select count(*)::int n from sales_file_receipts")).rows[0].n,2);
  assert.equal((await db.query<{paid:string|null}>("select receipt->>'receivedAt' paid from sales_file_receipts where state='unpaid'")).rows[0].paid,null);
  await db.query("update sales_file_modules set paused=true,revision=2 where id=$1",[scope.moduleId]);
  await assert.rejects(importAuthorizedDailyCsv(file(row(3)),scope,repo));
  await db.exec("reset role");
 }finally{await db.close();}
});

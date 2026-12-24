import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import type {SupabaseClient} from "@supabase/supabase-js";
import {listPdvUploadedRecoveryCandidates} from "../src/pdv-legal/uploaded-clip-recovery";

const migration="20261224011958_pdv_uploaded_recovery_candidates.sql";
const uuid=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const org=uuid(1);
const binding={agentId:uuid(2),cameraId:uuid(3),zoneId:uuid(4),branchCode:"1",terminalId:"ABCDEF123456"};
const rpcBinding={agent_id:uuid(2),camera_id:uuid(3),zone_id:uuid(4),branch_code:"1",terminal_id:"ABCDEF123456"};
const rpc="pdv_uploaded_recovery_candidates_v1";

test("recovery lists only present MP4s, preserves live leases, binding, scope and late uploads",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`
   create role anon;
   create role authenticated;
   create role service_role;
   create schema storage;
   create table storage.objects(bucket_id text,name text,archived_at timestamptz,is_delete_marker boolean);
   create unique index idx_objects_current_version on storage.objects(bucket_id,name collate "C") where archived_at is null;
   create table public.pdv_sale_clips (
    id uuid primary key, organization_id uuid default '${org}', agent_id uuid default '${binding.agentId}',
    camera_id uuid default '${binding.cameraId}', zone_id uuid default '${binding.zoneId}',
    branch_code text default '1', terminal_id text default 'abcdef123456', status text default 'unavailable',
    local_module_id uuid, attempts integer default 1, updated_at timestamptz default now(),
    lease_expires_at timestamptz, requested_start_at timestamptz,
    requested_end_at timestamptz default now(), expires_at timestamptz default now()+interval '1 day'
   );
   grant usage on schema storage to service_role;
   grant select on storage.objects,public.pdv_sale_clips to service_role;
   insert into public.pdv_sale_clips(id,requested_start_at)
   select ('10000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,now()-n*interval '1 minute' from generate_series(11,66) n;
   update public.pdv_sale_clips set status='claimed', lease_expires_at=now()+interval '1 hour' where id='${uuid(31)}';
   update public.pdv_sale_clips set status='claimed', lease_expires_at=now()-interval '1 minute' where id='${uuid(32)}';
   update public.pdv_sale_clips set status='retry' where id='${uuid(33)}';
   update public.pdv_sale_clips set status='ready' where id='${uuid(34)}';
   update public.pdv_sale_clips set local_module_id='${uuid(5)}' where id='${uuid(35)}';
   update public.pdv_sale_clips set expires_at=now() where id='${uuid(36)}';
   update public.pdv_sale_clips set requested_start_at=now()-interval '25 hours' where id='${uuid(37)}';
   update public.pdv_sale_clips set attempts=0 where id='${uuid(38)}';
   update public.pdv_sale_clips set organization_id='${uuid(5)}' where id='${uuid(39)}';
   update public.pdv_sale_clips set terminal_id='BAD' where id='${uuid(40)}';
   update public.pdv_sale_clips set zone_id='${uuid(5)}' where id='${uuid(41)}';
   update public.pdv_sale_clips set agent_id='${uuid(5)}' where id='${uuid(42)}';
   update public.pdv_sale_clips set camera_id='${uuid(5)}' where id='${uuid(43)}';
   update public.pdv_sale_clips set branch_code='2' where id='${uuid(44)}';
  `);
  await db.exec(readFileSync("supabase/migrations/"+migration,"utf8"));
  const list=async()=>{
   await db.exec("set role service_role");
   try{
    const {rows}=await db.query<{id:string}>(`select id from public.${rpc}($1,$2)`,[org,JSON.stringify([rpcBinding,rpcBinding])]);
    return rows.map(r=>r.id);
   }finally{await db.exec("reset role");}
  };
  for(const role of ["anon","authenticated"]){
   await db.exec("set role "+role);
   await assert.rejects(db.query(`select * from public.${rpc}($1,$2)`,[org,"[]"]),{code:"42501"});
   await db.exec("reset role");
  }
  assert.deepEqual(await list(),[]);
  const path=(i:number)=>org+"/"+binding.cameraId+"/"+uuid(i)+".mp4";
  await db.exec(`
   insert into storage.objects
   select 'pdv-sale-clips', organization_id||'/'||camera_id||'/'||id||'.mp4',null,false
   from public.pdv_sale_clips where id between '${uuid(30)}' and '${uuid(44)}';
   insert into storage.objects values
    ('pdv-sale-clips','${path(11)}',now(),false),
    ('pdv-sale-clips','${path(12)}',null,true),
    ('other','${path(13)}',null,false),
    ('pdv-sale-clips','${path(14)}.jpg',null,false),
    ('pdv-sale-clips','${path(15).replace(org,uuid(5))}',null,false);
  `);
  assert.deepEqual(await list(),[30,32,33].map(uuid));
  await db.exec(`insert into storage.objects values ('pdv-sale-clips','${path(11)}',null,false)`);
  assert.deepEqual(await list(),[11,30,32,33].map(uuid));
  await db.exec(`
   insert into storage.objects
   select 'pdv-sale-clips',organization_id||'/'||camera_id||'/'||id||'.mp4',null,false
   from public.pdv_sale_clips where id>='${uuid(45)}';
  `);
  const bounded=await list();
  assert.equal(bounded.length,16);
  assert.equal(bounded.at(-1),uuid(56));
  await db.exec(readFileSync("supabase/rollback/rollback_"+migration,"utf8"));
  await assert.rejects(db.query(`select * from public.${rpc}($1,$2)`,[org,"[]"]),{code:"42883"});
 }finally{await db.close();}
});

test("legacy listing only runs when the RPC is absent, never on timeout, denial or empty result",async()=>{
 const one={id:uuid(31)};
 for(const [code,expected] of [["",0],["57014",0],["42501",0],["PGRST202",1],["42883",1]] as const){
  let previous=0;
  const db={
   rpc:async(name:string,args:unknown)=>{
    assert.equal(name,rpc);
    assert.deepEqual(args,{p_organization_id:org,p_bindings:[rpcBinding]});
    return {error:code?{code,message:"missing "+rpc}:null,data:[]};
   },
   from:(table:string)=>{
    assert.equal(table,"pdv_sale_clips");
    previous++;
    const query:object=new Proxy({}, {get(_,op){return ()=>op==="limit"?{error:null,data:[one]}:query;}});
    return query;
   }
  } as unknown as SupabaseClient;
  const found=await listPdvUploadedRecoveryCandidates(db,org,[binding],Date.now());
  assert.deepEqual(found,expected?[one]:[]);
  assert.equal(previous,expected);
 }
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { makePdvScopedReadBudget, makePdvGlobalReadBudget, type PdvInternalRpc } from "../src/pdv-legal/supabase-rpc-adapter";

const orgA="00000000-0000-4000-8000-000000000001";
const orgB="00000000-0000-4000-8000-000000000002";
const branch="12345";
const revision="2026-12-18T15:00:00.123456+00:00";
const migrationPath="supabase/migrations/20261218171149_pdv_scoped_read_slot.sql";

test("scoped RPC makes one call per attempt, preserves microsecond revision, and fails closed", async () => {
  const calls: unknown[]=[];
  let outcome: unknown = "reserved";
  const rpc:PdvInternalRpc=async (name,args)=>{
    calls.push({name,args}); return {data:outcome,error:null};
  };
  const reserve=makePdvScopedReadBudget(rpc,orgA,{branchId:branch,updatedAt:revision});
  await reserve();
  assert.deepEqual(calls,[{name:"pdv_legal_try_reserve_scoped_read_slot",args:{
    p_organization_id:orgA,p_branch_code:branch,p_expected_updated_at:revision,
  }}]);
  for (const [data,reason] of [["rate_limited","pdv_rate_limited"],["lease_lost","pdv_lease_lost"],[true,"pdv_rpc_response_invalid"],[null,"pdv_rpc_response_invalid"]]) {
    outcome=data; await assert.rejects(reserve,new RegExp(String(reason)));
  }
  const broken=makePdvScopedReadBudget(async()=>({data:"reserved",error:{message:"SECRET"}}),orgA,{branchId:branch,updatedAt:revision});
  await assert.rejects(broken,e=> e instanceof Error && e.message==="pdv_rpc_unavailable");
  assert.throws(()=>makePdvScopedReadBudget(rpc,"bad",{branchId:branch,updatedAt:revision}),/pdv_rpc_scope_invalid/);
  assert.throws(()=>makePdvScopedReadBudget(rpc,orgA,{branchId:"../../",updatedAt:revision}),/pdv_rpc_scope_invalid/);
  assert.throws(()=>makePdvScopedReadBudget(rpc,orgA,{branchId:branch,updatedAt:"invalid"}),/pdv_rpc_scope_invalid/);
  assert.equal(calls.length,5);
  await makePdvGlobalReadBudget(async(name,args)=>{
    assert.equal(name,"pdv_legal_try_reserve_read_slot"); assert.deepEqual(args,{p_organization_id:orgA});
    return {data:true,error:null};
  },orgA)();
});

test("isolated Postgres shares the existing org budget, rejects stale/paused/cross-tenant scopes and preserves old RPC",async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema private; create table auth.users(id uuid primary key);
      create table public.organizations(id uuid primary key); create table public.sites(id uuid primary key);
      create table public.cameras(id uuid primary key, organization_id uuid references public.organizations(id));
      create table public.camera_profiles(id uuid primary key,camera_id uuid,organization_id uuid,is_active boolean);
      create table public.camera_zones(id uuid primary key,organization_id uuid,camera_profile_id uuid);
    `);
    for(const migration of ["20261015230000_pdv_legal_pilot_foundation_off.sql","20261016040000_pdv_legal_global_read_budget_off.sql","20261211154121_pdv_legal_official_branch_configuration.sql"])
      await db.exec(readFileSync("supabase/migrations/"+migration,"utf8"));
    await db.exec("begin;"+readFileSync(migrationPath,"utf8")+"commit;");
    await db.query("insert into organizations values($1),($2)",[orgA,orgB]);
    await db.query("insert into pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) values($1,'SAMPLE-NOT-A-REAL-SECRET','written-authorization-placeholder')",[orgA]);
    await db.query("insert into pdv_legal_read_budgets(organization_id,enabled,min_interval_ms) values($1,true,1100),($2,true,1100)",[orgA,orgB]);
    await db.query("insert into sites values($1),($2)",[orgA,orgB]);
    await db.query(`insert into pdv_legal_official_branches(organization_id,branch_code,site_id,authorization_reference,terminal_ids,status,credential_ciphertext,validated_at,updated_at)
      select org,branch,org,'test-authorized',array['ABCDEF123456'],status,'DUMMY-NOT-REAL-CREDENTIAL',$3::timestamptz,$3::timestamptz
      from (values ($1::uuid,'12345','enabled'),($1::uuid,'12346','enabled'),($1::uuid,'12347','paused'),($2::uuid,'12345','enabled')) as seed(org,branch,status)`,[orgA,orgB,revision]);
    await db.exec("set role service_role");
    const reserve=async(o:string|null,b:string|null,r:string|null)=>
      (await db.query<{result:string}>("select public.pdv_legal_try_reserve_scoped_read_slot($1::uuid,$2,$3::timestamptz) as result",[o,b,r])).rows[0]?.result;
    const budget=async()=> (await db.query<{next_allowed_at:string;updated_at:string;min_interval_ms:number;interval_ms:string|null}>("select next_allowed_at::text as next_allowed_at,updated_at::text as updated_at,min_interval_ms,extract(epoch from (case when isfinite(next_allowed_at) then next_allowed_at-updated_at else null end))*1000 as interval_ms from pdv_legal_read_budgets where organization_id=$1",[orgA])).rows[0];
    // Compare PostgreSQL timestamp text: the initial value is -infinity, not a JavaScript Date.
    const initial=await budget();
    for(const input of [[orgA,"99999",revision],[orgA,"12347",revision],[orgA,branch,"2026-12-18T15:00:00.123000+00:00"],[null,branch,revision],[orgA,null,revision],[orgA,branch,null]] as const)
      assert.equal(await reserve(input[0],input[1],input[2]),"lease_lost");
    assert.equal(await reserve(orgB,branch,revision),"rate_limited","connection absent");
    assert.deepEqual(await budget(),initial,"invalid scope must consume no slot");
    assert.equal(await reserve(orgA,branch,revision),"reserved");
    const granted=await budget();
    assert.notDeepEqual(granted,initial);
    assert.equal(Number(granted?.interval_ms),1100,"reservation advances the configured interval exactly");
    // Keep the budget closed during assertions independently of shared-runner scheduling.
    // The actual interval was verified above; only the isolated fixture clock boundary changes.
    const closeWindow=()=>db.query("update pdv_legal_read_budgets set next_allowed_at=clock_timestamp()+interval '1 hour' where organization_id=$1",[orgA]);
    await closeWindow();
    const blocked=await budget();
    assert.equal(await reserve(orgA,"12346",revision),"rate_limited","second branch shares same global cap");
    const legacy=()=>db.query<{ok:boolean}>("select public.pdv_legal_try_reserve_read_slot($1::uuid) as ok",[orgA]).then(r=>r.rows[0]?.ok);
    assert.equal(await legacy(),false,"legacy and official share cap");
    assert.deepEqual(await budget(),blocked,"failed attempt must not extend budget");
    await db.query("update pdv_legal_read_budgets set next_allowed_at=clock_timestamp()-interval '1 second' where organization_id=$1",[orgA]);
    assert.equal(await legacy(),true);
    assert.equal(Number((await budget())?.interval_ms),1100,"legacy advances the same interval");
    await closeWindow();
    assert.equal(await reserve(orgA,branch,revision),"rate_limited");
    await db.query("update pdv_legal_official_branches set updated_at=clock_timestamp() where organization_id=$1 and branch_code=$2",[orgA,branch]);
    assert.equal(await reserve(orgA,branch,revision),"lease_lost","credential/config revision changed");
    await db.query("update pdv_legal_read_budgets set enabled=false where organization_id=$1",[orgA]);
    assert.equal(await reserve(orgA,"12346",revision),"rate_limited","disabled budget remains disabled");
    await db.exec("reset role");
    const p=await db.query("select has_function_privilege('anon','public.pdv_legal_try_reserve_scoped_read_slot(uuid,text,timestamptz)','execute') as anon, has_function_privilege('authenticated','public.pdv_legal_try_reserve_scoped_read_slot(uuid,text,timestamptz)','execute') as authenticated, has_function_privilege('service_role','public.pdv_legal_try_reserve_scoped_read_slot(uuid,text,timestamptz)','execute') as service, (select prosecdef from pg_proc where oid='public.pdv_legal_try_reserve_scoped_read_slot(uuid,text,timestamptz)'::regprocedure) as definer");
    assert.deepEqual(p.rows[0],{anon:false,authenticated:false,service:true,definer:false});
    await db.exec("set role anon");
    await assert.rejects(()=>reserve(orgA,"12346",revision),/permission denied/);
  }finally{await db.close();}
});

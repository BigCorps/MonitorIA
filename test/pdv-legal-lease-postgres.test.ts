import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { normalizePdvLegalSale } from "../src/pdv-legal/contract";
import { preparePdvAuditStorageRows } from "../src/pdv-legal/storage-rows";

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const BATCH_1 = "00000000-0000-4000-8000-000000000011";
const BATCH_2 = "00000000-0000-4000-8000-000000000012";
type Lease = { out_batch_id:string;out_lease_token:string;out_window_from:string;out_window_to:string;out_attempt_count:number };

async function database():Promise<PGlite>{
  const db = new PGlite();
  await db.exec([
    "create role anon;", "create role authenticated;", "create role service_role bypassrls;",
    "create schema auth;", "create schema private;",
    "create table auth.users(id uuid primary key);",
    "create table public.organizations(id uuid primary key);",
    "create table public.cameras(id uuid primary key, organization_id uuid references public.organizations(id),status text,pairing_status text,operational_access_enabled boolean default false,last_seen_at timestamptz);",
    "create table public.camera_entitlements(camera_id uuid primary key references public.cameras(id), organization_id uuid references public.organizations(id),monitoring_allowed boolean,capture_ends_at timestamptz);",
    "create table public.camera_profiles(id uuid primary key,camera_id uuid references public.cameras(id),organization_id uuid references public.organizations(id),is_active boolean);",
    "create table public.camera_zones(id uuid primary key,organization_id uuid references public.organizations(id),camera_profile_id uuid references public.camera_profiles(id));",
  ].join("\n"));
  for(const migration of [
    "20261015230000_pdv_legal_pilot_foundation_off.sql",
    "20261016020000_pdv_legal_minimal_storage_off.sql",
    "20261016040000_pdv_legal_global_read_budget_off.sql",
    "20261016050000_pdv_legal_atomic_batch_off.sql",
    "20261016060000_pdv_legal_leased_sync_off.sql",
    "20261019190000_pdv_legal_live_camera_gate_off.sql",
    "20261119115603_pdv_product_name_from_fiscal_item.sql",
  ]) await db.exec(readFileSync("supabase/migrations/"+migration,"utf8"));
  return db;
}
async function claim(db:PGlite,org=ORG,branch="37651") {
  const result=await db.query<Lease>(
    "select * from public.pdv_legal_claim_batch($1::uuid,$2,90)",[org,branch]);
  return result.rows[0]??null;
}
async function enabled(db:PGlite){
  await db.query("insert into public.pdv_legal_sync_checkpoints(organization_id,branch_code) values($1,'37651')",[ORG]);
  await db.query("insert into public.pdv_legal_read_budgets(organization_id) values($1)",[ORG]);
  await db.query("insert into public.pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) values($1,'DUMMY-NO-SECRET-PLACEHOLDER','written-authorization-placeholder')",[ORG]);
  await db.query("insert into public.pdv_legal_sync_batches(id,organization_id,branch_code,window_from,window_to) values($1,$2,'37651','2026-10-15T08:00:00Z','2026-10-15T09:00:00Z'),($3,$2,'37651','2026-10-15T09:00:00Z','2026-10-15T10:00:00Z')",[BATCH_1,ORG,BATCH_2]);
  await db.query("update public.pdv_legal_sync_checkpoints set status='enabled' where organization_id=$1",[ORG]);
  await db.query("update public.pdv_legal_read_budgets set enabled=true where organization_id=$1",[ORG]);
}
const permit=async(db:PGlite,fn:string,args:unknown[]) =>
  db.query<{ok:boolean}>(fn,args).then(r=>r.rows[0]?.ok);
const leaseBool=(db:PGlite,fn:string,args:unknown[])=>
  permit(db,"select public."+fn+" as ok",args);
const rows=preparePdvAuditStorageRows(ORG,normalizePdvLegalSale({
  lojaId:37651,terminalId:1,vendaId:99,dtAbertura:"2026-10-15T05:02:00-03:00",
  dtRecebimento:"2026-10-15T05:03:40-03:00",valorTotal:10,
  formaPgtos:[{forma:"PIX",numCartao:"SECRET_NEVER_STORED"}],
  itens:[{quantidade:1,codRef:"789",codProduto:"123",isCancelado:false,dtMovimento:"2026-10-15T05:02:12-03:00"}],
}));
async function commit(db:PGlite,lease:Lease,tenant=ORG){
  return db.query<{total:number}>(
    "select public.pdv_legal_commit_prepared_batch($1::uuid,'37651',$2::uuid,$3::uuid,$4::jsonb,$5::jsonb) as total",
    [tenant,lease.out_batch_id,lease.out_lease_token,JSON.stringify([rows.sale]),JSON.stringify(rows.items)]);
}

test("fila durável OFF requer checkpoint e orçamento habilitados explicitamente",async()=>{
  const db=await database();
  try{
    await db.query("insert into public.organizations(id) values($1),($2)",[ORG,OTHER]);
    await db.query("insert into public.pdv_legal_sync_checkpoints(organization_id,branch_code) values($1,'37651')",[ORG]);
    await db.query("insert into public.pdv_legal_read_budgets(organization_id) values($1)",[ORG]);
    await db.query("insert into public.pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) values($1,'DUMMY-NO-SECRET-PLACEHOLDER','written-authorization-placeholder')",[ORG]);
    await db.query("insert into public.pdv_legal_sync_batches(id,organization_id,branch_code,window_from,window_to) values($1,$2,'37651','2026-10-15T08:00:00Z','2026-10-15T09:00:00Z')",[BATCH_1,ORG]);
    assert.equal(await claim(db),null);
    await db.query("update public.pdv_legal_sync_checkpoints set status='enabled' where organization_id=$1",[ORG]);
    assert.equal(await claim(db),null,"precisa também de orçamento habilitado");
    await db.query("update public.pdv_legal_read_budgets set enabled=true where organization_id=$1",[ORG]);
    assert.equal((await claim(db))?.out_batch_id,BATCH_1);
    assert.equal(await claim(db,OTHER),null,"outra organização não consegue reservar");
    const privilege=await db.query<{user_exec:boolean;worker_exec:boolean;anon_read:boolean}>(
      "select has_function_privilege('authenticated','public.pdv_legal_claim_batch(uuid,text,integer)','EXECUTE') as user_exec,"+
      "has_function_privilege('service_role','public.pdv_legal_claim_batch(uuid,text,integer)','EXECUTE') as worker_exec,"+
      "has_table_privilege('anon','public.pdv_legal_sync_batches','SELECT') as anon_read"
    );
    assert.deepEqual(privilege.rows[0],{user_exec:false,worker_exec:true,anon_read:false});
  }finally{await db.close();}
});

test("lease antigo nunca consegue confirmar, renovar ou liberar lote após reaquisição",async()=>{
  const db=await database();
  try{
    await db.query("insert into public.organizations(id) values($1),($2)",[ORG,OTHER]);
    await enabled(db);
    const first=await claim(db);
    assert.ok(first);
    assert.equal(first.out_batch_id,BATCH_1);
    assert.equal(await claim(db),null,"não permite segundo lote ativo na mesma filial");

    const invalidLease={...first,out_lease_token:OTHER};
    await assert.rejects(()=>commit(db,invalidLease),/pdv_batch_lease_invalid/);
    await assert.rejects(()=>commit(db,first,OTHER),/pdv_batch_lease_invalid/);

    await db.query("update public.pdv_legal_sync_batches set leased_until=clock_timestamp()-interval '1 second' where id=$1",[BATCH_1]);
    assert.equal(await leaseBool(db,"pdv_legal_renew_batch_lease($1::uuid,$2::uuid,$3::uuid,90)",[ORG,BATCH_1,first.out_lease_token]),false);
    const retry=await claim(db);
    assert.ok(retry);
    assert.equal(retry.out_batch_id,BATCH_1,"lease vencido deve ser reprocessado primeiro");
    assert.notEqual(retry.out_lease_token,first.out_lease_token);
    assert.equal(retry.out_attempt_count,2);
    await assert.rejects(()=>commit(db,first),/pdv_batch_lease_invalid/);
    assert.equal(await leaseBool(db,"pdv_legal_release_failed_batch($1::uuid,$2::uuid,$3::uuid,'rate_limited',60)",[ORG,BATCH_1,first.out_lease_token]),false);
    assert.equal(await leaseBool(db,"pdv_legal_renew_batch_lease($1::uuid,$2::uuid,$3::uuid,90)",[ORG,BATCH_1,retry.out_lease_token]),true);

    const success=await commit(db,retry);
    assert.equal(success.rows[0]?.total,1);
    const checkpoint=await db.query<{last:string;state:string}>(
      "select cp.last_successful_at::text as last,b.state from public.pdv_legal_sync_checkpoints cp "+
      "join public.pdv_legal_sync_batches b on b.organization_id=cp.organization_id and b.branch_code=cp.branch_code "+
      "where cp.organization_id=$1 and b.id=$2",[ORG,BATCH_1]);
    assert.equal(checkpoint.rows[0]?.state,"committed");
    assert.ok(checkpoint.rows[0]?.last.includes("09:00:00"));
    await assert.rejects(()=>commit(db,retry),/pdv_batch_lease_invalid/);
    assert.equal((await claim(db))?.out_batch_id,BATCH_2);
    const inDb=await db.query<{quantity:string}>(
      "select quantity::text from public.pdv_legal_sale_items where organization_id=$1",[ORG]);
    assert.equal(Number(inDb.rows[0]?.quantity),1);
  }finally{await db.close();}
});

test("falha enumerada agenda retry sem avançar checkpoint e limita tentativas",async()=>{
  const db=await database();
  try{
    await db.query("insert into public.organizations(id) values($1),($2)",[ORG,OTHER]);
    await enabled(db);
    for(let attempt=1;attempt<=4;attempt++){
      const lease=await claim(db);
      assert.ok(lease);
      assert.equal(lease.out_attempt_count,attempt);
      assert.equal(await leaseBool(db,"pdv_legal_release_failed_batch($1::uuid,$2::uuid,$3::uuid,'provider_unavailable',60)",[ORG,BATCH_1,OTHER]),false);
      assert.equal(await leaseBool(db,"pdv_legal_release_failed_batch($1::uuid,$2::uuid,$3::uuid,'provider_unavailable',60)",[ORG,BATCH_1,lease.out_lease_token]),true);
      const state=await db.query<{state:string,attempt_count:number}>(
        "select state,attempt_count from public.pdv_legal_sync_batches where id=$1",[BATCH_1]);
      assert.equal(state.rows[0]?.state,attempt===4?"exhausted":"retry_wait");
      assert.equal(state.rows[0]?.attempt_count,attempt);
      if(attempt<4){
        assert.equal(await claim(db),null,"janela posterior não pode ultrapassar retry_wait anterior");
        await db.query("update public.pdv_legal_sync_batches set retry_after=clock_timestamp()-interval '1 second' where id=$1",[BATCH_1]);
      }
    }
    const cp=await db.query<{last:string|null}>("select last_successful_at::text as last from public.pdv_legal_sync_checkpoints where organization_id=$1",[ORG]);
    assert.equal(cp.rows[0]?.last,null);
    assert.equal(await claim(db),null,"exhausted impede avanço do checkpoint sobre uma lacuna");
  }finally{await db.close();}
});

test("invalid_payload interrompe imediatamente para revisão, sem novas tentativas",async()=>{
  const db=await database();
  try{
    await db.query("insert into public.organizations(id) values($1),($2)",[ORG,OTHER]);
    await enabled(db);
    const lease=await claim(db);
    assert.ok(lease);
    assert.equal(await leaseBool(db,"pdv_legal_release_failed_batch($1::uuid,$2::uuid,$3::uuid,'invalid_payload',60)",[ORG,BATCH_1,lease.out_lease_token]),true);
    const state=await db.query<{state:string,attempt_count:number}>(
      "select state,attempt_count from public.pdv_legal_sync_batches where id=$1",[BATCH_1]);
    assert.equal(state.rows[0]?.state,"exhausted");
    assert.equal(state.rows[0]?.attempt_count,1);
    assert.equal(await claim(db),null,"não saltar para segunda janela sem revisão humana");
  }finally{await db.close();}
});

test("ativação do PDV exige câmera online recente e não consulta vendas retroativas",async()=>{
  const db=await database();
  const cam="00000000-0000-4000-8000-000000000040";
  const prof="00000000-0000-4000-8000-000000000041";
  const zone="00000000-0000-4000-8000-000000000042";
  try{
    await db.query("insert into public.organizations(id) values($1),($2)",[ORG,OTHER]);
    await db.query("insert into public.pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) values($1,'DUMMY-NO-SECRET-PLACEHOLDER','written-authorization-placeholder')",[ORG]);
    await db.query("insert into public.pdv_legal_read_budgets(organization_id,enabled) values($1,true)",[ORG]);
    assert.equal((await db.query<{activated:string|null}>("select public.pdv_legal_begin_live_sync($1::uuid,'37766')::text as activated",[ORG])).rows[0]?.activated,null);
    await db.query("insert into public.cameras(id,organization_id,status,pairing_status,operational_access_enabled,last_seen_at) values($1,$2,'online','paired',true,clock_timestamp())",[cam,ORG]);
    await db.query("insert into public.camera_entitlements(camera_id,organization_id,monitoring_allowed) values($1,$2,true)",[cam,ORG]);
    await db.query("insert into public.camera_profiles(id,camera_id,organization_id,is_active) values($1,$2,$3,true)",[prof,cam,ORG]);
    await db.query("insert into public.camera_zones(id,camera_profile_id,organization_id) values($1,$2,$3)",[zone,prof,ORG]);
    await db.query("insert into public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id) values($1,$2,'37766','8CFE728B0857',$3)",[ORG,cam,zone]);
    const first=await db.query<{activated:string}>("select public.pdv_legal_begin_live_sync($1::uuid,'37766')::text as activated",[ORG]);
    assert.ok(first.rows[0]?.activated);
    const again=await db.query<{activated:string}>("select public.pdv_legal_begin_live_sync($1::uuid,'37766')::text as activated",[ORG]);
    assert.equal(again.rows[0]?.activated,first.rows[0]?.activated,"não resetar instante inicial");
    const cp=await db.query<{status:string,last:string|null}>("select status,last_successful_at::text as last from public.pdv_legal_sync_checkpoints where organization_id=$1",[ORG]);
    assert.deepEqual(cp.rows[0],{status:"enabled",last:null},"checkpoint só avança depois de commit atômico");
    await db.query("update public.cameras set last_seen_at=clock_timestamp()-interval '10 minutes' where id=$1",[cam]);
    assert.equal((await db.query<{activated:string|null}>("select public.pdv_legal_begin_live_sync($1::uuid,'37766')::text as activated",[ORG])).rows[0]?.activated,null);
    assert.equal((await db.query<{activated:string|null}>("select public.pdv_legal_begin_live_sync($1::uuid,'37766')::text as activated",[OTHER])).rows[0]?.activated,null);
    const roles=await db.query<{a:boolean;s:boolean}>(
      "select has_function_privilege('authenticated','public.pdv_legal_begin_live_sync(uuid,text)','EXECUTE') a,"+
      "has_function_privilege('service_role','public.pdv_legal_begin_live_sync(uuid,text)','EXECUTE') s");
    assert.deepEqual(roles.rows[0],{a:false,s:true});
  }finally{await db.close();}
});

test("migração de nome fiscal preserva lotes legados, escopo, privilégios e atomicidade", async () => {
  const db = await database();
  const migration = readFileSync("supabase/migrations/20261119115603_pdv_product_name_from_fiscal_item.sql", "utf8");
  try {
    await db.query("insert into public.organizations(id) values($1),($2)", [ORG, OTHER]);
    await enabled(db);
    const first = await claim(db);
    assert.ok(first);
    await commit(db, first);

    await db.exec(migration);
    await db.exec(migration);
    const existing = await db.query("select product_name from public.pdv_legal_sale_items");
    assert.deepEqual(existing.rows, [{product_name: null}]);
    const signature = "public.pdv_legal_commit_prepared_batch(uuid,text,uuid,uuid,jsonb,jsonb)";
    const permissions = await db.query(
      "select rolname, has_function_privilege(rolname, $1, 'execute') as permitted " +
      "from pg_roles where rolname in ('anon','authenticated','service_role') order by rolname",
      [signature],
    );
    assert.deepEqual(permissions.rows, [
      {rolname: "anon", permitted: false},
      {rolname: "authenticated", permitted: false},
      {rolname: "service_role", permitted: true},
    ]);
    const security = await db.query(
      "select not p.prosecdef as invoker, p.proconfig, c.relrowsecurity " +
      "from pg_proc p cross join pg_class c where p.oid=$1::regprocedure " +
      "and c.oid='public.pdv_legal_sale_items'::regclass",
      [signature],
    );
    assert.deepEqual(security.rows, [{invoker: true, proconfig: ['search_path=""'], relrowsecurity: true}]);

    const second = await claim(db);
    assert.ok(second);
    const write = (item: Record<string, unknown>, tenant = ORG) => db.query(
      "select public.pdv_legal_commit_prepared_batch($1::uuid,'37651',$2::uuid,$3::uuid,$4::jsonb,$5::jsonb) as total",
      [tenant, second.out_batch_id, second.out_lease_token, JSON.stringify([rows.sale]), JSON.stringify([item])],
    );
    await db.exec("set role service_role");
    await assert.rejects(() => write(rows.items[0]!, OTHER), /pdv_batch_lease_invalid/);
    await assert.rejects(() => write({...rows.items[0], terminal_id: "other"}), /pdv_batch_item_scope_or_time_invalid/);
    await assert.rejects(() => write({...rows.items[0], product_name: "x".repeat(151)}), /pdv_batch_item_scope_or_time_invalid/);
    await assert.rejects(() => write({...rows.items[0], product_name: {name: "Café"}}), /pdv_batch_item_scope_or_time_invalid/);
    await assert.rejects(() => write({...rows.items[0], product_name: ""}), /pdv_sale_item_product_name_length/);
    const unchanged = await db.query(
      "select i.product_name, b.state from public.pdv_legal_sale_items i " +
      "join public.pdv_legal_sync_batches b on b.organization_id=i.organization_id where b.id=$1",
      [second.out_batch_id],
    );
    assert.deepEqual(unchanged.rows, [{product_name: null, state: "leased"}]);
    assert.deepEqual((await write({...rows.items[0], product_name: "Café com leite"})).rows, [{total: 1}]);
    assert.deepEqual((await db.query("select product_name from public.pdv_legal_sale_items")).rows,
      [{product_name: "Café com leite"}]);
    await assert.rejects(() => write(rows.items[0]!), /pdv_batch_lease_invalid/);
  } finally {
    await db.close();
  }
});

test("recent lane imports with exhausted history, never advances contiguous cursor, and preserves exclusive leases",async()=>{
  const db=await database();
  try{
    await db.exec(readFileSync("supabase/migrations/20261128212635_pdv_independent_recent_fiscal_lane.sql","utf8"));
    await db.query("insert into public.organizations(id) values($1),($2)",[ORG,OTHER]);
    await enabled(db);
    await db.query("update public.pdv_legal_sync_checkpoints set activation_started_at='2026-10-15T08:00:00Z',last_successful_at='2026-10-15T08:00:00Z' where organization_id=$1",[ORG]);
    await db.query("update public.pdv_legal_sync_batches set state='exhausted',attempt_count=4,failure_code='provider_unavailable' where id=$1",[BATCH_1]);
    assert.equal(await claim(db),null);
    const recent=await db.query<Lease>("select * from public.pdv_legal_claim_recent_batch($1::uuid,'37651',90)",[ORG]);
    const lease=recent.rows[0];assert.ok(lease);
    assert.notEqual(lease.out_batch_id,BATCH_1);
    assert.equal((await db.query<Lease>("select * from public.pdv_legal_claim_recent_batch($1::uuid,'37651',90)",[ORG])).rows.length,0);
    assert.equal(await claim(db),null);
    assert.equal((await commit(db,lease)).rows[0]?.total,1);
    const cp=await db.query<{history:string,recent:string}>("select last_successful_at::text as history,last_recent_successful_at::text as recent from public.pdv_legal_sync_checkpoints where organization_id=$1",[ORG]);
    assert.match(cp.rows[0]!.history,/2026-10-15 08:00:00/);assert.ok(cp.rows[0]!.recent);
    assert.equal(await claim(db),null);
    await db.query("update public.pdv_legal_sync_batches set state='prepared',attempt_count=0,failure_code=null where id=$1",[BATCH_1]);
    const historical=await claim(db);assert.ok(historical);assert.equal(historical.out_batch_id,BATCH_1);
    assert.equal((await commit(db,historical)).rows[0]?.total,1);
    const count=await db.query<{count:number}>("select count(*)::int as count from public.pdv_legal_sale_records where organization_id=$1",[ORG]);
    assert.equal(count.rows[0]?.count,1,"overlap remains deduplicated");
    const privilege=await db.query<{ok:boolean}>("select not has_function_privilege('anon','public.pdv_legal_claim_recent_batch(uuid,text,integer)','EXECUTE') and has_function_privilege('service_role','public.pdv_legal_claim_recent_batch(uuid,text,integer)','EXECUTE') as ok");
    assert.equal(privilege.rows[0]?.ok,true);
  }finally{await db.close();}
});

test("recent lane can run with a healthy historical checkpoint", async () => {
  const db = await database();
  try {
    for (const migration of ["20261128212635_pdv_independent_recent_fiscal_lane.sql",
      "20261209182742_pdv_recent_claim_independent_of_history.sql"]) {
      await db.exec(readFileSync("supabase/migrations/" + migration, "utf8"));
    }
    await db.query("insert into public.organizations(id) values($1),($2)", [ORG,OTHER]);
    await enabled(db);
    await db.query("update public.pdv_legal_sync_checkpoints set activation_started_at=now()-interval '1 day',last_successful_at=now() where organization_id=$1",[ORG]);
    const recent = await db.query<Lease>("select * from public.pdv_legal_claim_recent_batch($1::uuid,'37651',90)",[ORG]);
    assert.ok(recent.rows[0]);
    assert.equal((await commit(db,recent.rows[0]!)).rows[0]?.total,1);
    const result = await db.query<{ intact: boolean }>("select last_successful_at > last_recent_successful_at as intact from public.pdv_legal_sync_checkpoints where organization_id=$1",[ORG]);
    assert.equal(result.rows[0]?.intact,true);
  } finally {
    await db.close();
  }
});

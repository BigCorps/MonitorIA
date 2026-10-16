import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { normalizePdvLegalSale } from "../src/pdv-legal/contract";
import { preparePdvAuditStorageRows } from "../src/pdv-legal/storage-rows";

const org="00000000-0000-4000-8000-000000000001";
const other="00000000-0000-4000-8000-000000000002";
const prepare=(quantity:number)=>preparePdvAuditStorageRows(org,normalizePdvLegalSale({
  lojaId:37651,terminalId:1,vendaId:99,
  dtAbertura:"2026-10-15T09:02:00-03:00",
  dtRecebimento:"2026-10-15T09:04:12-03:00",
  valorTotal:20,formaPgtos:[{forma:"PIX",numCartao:"SECRET_NOT_STORED"}],
  cliente:{nome:"SECRET_PERSON"},
  itens:[{codRef:"789",codProduto:"12",quantidade:quantity,isCancelado:false,
    dtMovimento:"2026-10-15T09:02:31-03:00"}],
}));
test("batch atômico commita venda/itens/checkpoint ou faz rollback integral",async()=>{
  const db=new PGlite();
  try{
    await db.exec([
      "create role anon;","create role authenticated;","create role service_role bypassrls;",
      "create schema auth;","create schema private;",
      "create table auth.users(id uuid primary key);",
      "create table public.organizations(id uuid primary key);",
      "create table public.cameras(id uuid primary key,organization_id uuid references public.organizations(id));",
      "create table public.camera_profiles(id uuid primary key,camera_id uuid references public.cameras(id),organization_id uuid references public.organizations(id),is_active boolean);",
      "create table public.camera_zones(id uuid primary key,organization_id uuid references public.organizations(id),camera_profile_id uuid references public.camera_profiles(id));",
    ].join("\n"));
    for(const filename of [
      "20261015230000_pdv_legal_pilot_foundation_off.sql",
      "20261016020000_pdv_legal_minimal_storage_off.sql",
      "20261016050000_pdv_legal_atomic_batch_off.sql",
    ])await db.exec(readFileSync("supabase/migrations/"+filename,"utf8"));
    await db.query("insert into public.organizations(id) values($1),($2)",[org,other]);
    const makeBatch=async(id:string,end:string)=>{
      await db.query("insert into public.pdv_legal_sync_batches(id,organization_id,branch_code,window_from,window_to) values($1,$2,'37651','2026-10-15T09:00:00Z',$3)",[id,org,end]);
    };
    const call=async(id:string,sales:readonly unknown[],items:readonly unknown[],tenant=org)=>
      db.query<{count:number}>(
        "select public.pdv_legal_commit_prepared_batch($1::uuid,'37651',$2::uuid,$3::jsonb,$4::jsonb) as count",
        [tenant,id,JSON.stringify(sales),JSON.stringify(items)]
      );
    const batchA="00000000-0000-4000-8000-000000000010";
    const batchB="00000000-0000-4000-8000-000000000011";
    await makeBatch(batchA,"2026-10-15T10:00:00Z");
    await makeBatch(batchB,"2026-10-15T11:00:00Z");
    const first=prepare(2);
    await assert.rejects(()=>call(batchA,[first.sale],first.items,other),/pdv_batch_not_prepared/);
    assert.equal((await call(batchA,[first.sale],first.items)).rows[0]?.count,1);
    const good=await db.query<{registered_units:string,quantity:string,state:string}>(
      "select s.registered_units::text, i.quantity::text, b.state from public.pdv_legal_sale_records s "+
      "join public.pdv_legal_sale_items i using(organization_id,branch_code,terminal_id,sale_id) "+
      "join public.pdv_legal_sync_batches b on b.id=$1 where s.organization_id=$2",[batchA,org]);
    assert.equal(Number(good.rows[0]?.registered_units),2);
    assert.equal(Number(good.rows[0]?.quantity),2);
    assert.equal(good.rows[0]?.state,"committed");
    await assert.rejects(()=>call(batchA,[first.sale],first.items),/pdv_batch_not_prepared/);
    const second=prepare(3);
    await assert.rejects(()=>call(batchB,[second.sale],[{...second.items[0],quantity:-3}]),/violates|check constraint/i);
    const unchanged=await db.query<{total:string,qty:string,last:string,batch:string}>(
      "select s.registered_units::text as total,i.quantity::text as qty,c.last_successful_at::text as last,b.state as batch "+
      "from public.pdv_legal_sale_records s join public.pdv_legal_sale_items i using(organization_id,branch_code,terminal_id,sale_id) "+
      "join public.pdv_legal_sync_checkpoints c using(organization_id,branch_code) "+
      "join public.pdv_legal_sync_batches b on b.id=$1 where s.organization_id=$2",[batchB,org]);
    assert.equal(Number(unchanged.rows[0]?.total),2);
    assert.equal(Number(unchanged.rows[0]?.qty),2);
    assert.equal(unchanged.rows[0]?.batch,"prepared");
    assert.ok(unchanged.rows[0]?.last.includes("10:00:00"));
    assert.equal((await call(batchB,[second.sale],second.items)).rows[0]?.count,1);
    const after=await db.query<{total:string,qty:string,count:number,last:string}>(
      "select s.registered_units::text as total,i.quantity::text as qty,"+
      "(select count(*)::integer from public.pdv_legal_sale_items) as count, "+
      "c.last_successful_at::text as last "+
      "from public.pdv_legal_sale_records s join public.pdv_legal_sale_items i using(organization_id,branch_code,terminal_id,sale_id) "+
      "join public.pdv_legal_sync_checkpoints c using(organization_id,branch_code) where s.organization_id=$1",[org]);
    assert.equal(Number(after.rows[0]?.total),3);
    assert.equal(Number(after.rows[0]?.qty),3);
    assert.equal(after.rows[0]?.count,1);
    assert.ok(after.rows[0]?.last.includes("11:00:00"));
    const columns=await db.query<{column_name:string}>(
      "select column_name from information_schema.columns where table_name like 'pdv_legal_%'");
    assert.equal(columns.rows.some(x=>/cartao|cliente|cpf|payload|fiscal/i.test(x.column_name)),false);
    const perms=await db.query<{can_anon:boolean,can_worker:boolean}>(
      "select has_function_privilege('anon','public.pdv_legal_commit_prepared_batch(uuid,text,uuid,jsonb,jsonb)','EXECUTE') as can_anon,"+
      "has_function_privilege('service_role','public.pdv_legal_commit_prepared_batch(uuid,text,uuid,jsonb,jsonb)','EXECUTE') as can_worker");
    assert.deepEqual(perms.rows[0],{can_anon:false,can_worker:true});
  }finally{await db.close();}
});

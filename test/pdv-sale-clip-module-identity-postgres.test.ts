import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";

const migration=readFileSync(new URL("../supabase/migrations/20261219200043_pdv_sale_clip_module_identity_additive.sql",import.meta.url),"utf8");
const retireMigration=readFileSync(new URL("../supabase/migrations/20261219203302_pdv_retire_legacy_clip_identity.sql",import.meta.url),"utf8");
const oldKey="pdv_sale_clips_organization_id_branch_code_terminal_id_sale_key";
const keys="organization_id,branch_code,terminal_id,sale_id,part_index";
const scopedKeys=keys+",local_module_id";
const org="10000000-0000-4000-8000-000000000001";
const a="10000000-0000-4000-8000-000000000002";
const b="10000000-0000-4000-8000-000000000003";

test("stage 1 preserves old writers; stage 2 collision acceptance needs explicit separate migration",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create table public.pdv_sale_clips(
   organization_id uuid not null, branch_code text not null, terminal_id text not null,
   sale_id text not null, part_index int not null, local_module_id uuid,
   constraint ${oldKey} unique (${keys})
  );`);
  const insert=(module:string|null,sale:string,part:number,conflict:string)=>db.query(
   `insert into public.pdv_sale_clips(${scopedKeys}) values($1,'1','2',$2,$3,$4)
    on conflict (${conflict}) do nothing returning sale_id`,[org,sale,part,module]);
  await assert.rejects(db.exec(retireMigration),/pdv_clip_identity_migration_precondition_failed/);
  await db.exec("rollback");
  assert.equal((await insert(null,"official-existing",0,keys)).rows.length,1);
  assert.equal((await insert(a,"existing-local",0,keys)).rows.length,1);
  await db.exec(migration);
  // Both previously deployed and upgraded writers remain idempotent.
  assert.equal((await insert(null,"official-existing",0,keys)).rows.length,0);
  assert.equal((await insert(null,"official-existing",0,scopedKeys)).rows.length,0);
  assert.equal((await insert(a,"existing-local",0,scopedKeys)).rows.length,0);
  await assert.rejects(insert(b,"existing-local",0,scopedKeys),{code:"23505"});
  await assert.rejects(insert(a,"official-existing",0,scopedKeys),{code:"23505"});
  assert.equal((await insert(a,"existing-local",1,scopedKeys)).rows.length,1);
  // Only after the scoped writers/readers have been deployed.
  await db.exec(retireMigration);
  for(const module of [null,a,b]){
   for(const part of [0,1]){
    assert.equal((await insert(module,"same-fiscal-id",part,scopedKeys)).rows.length,1);
    assert.equal((await insert(module,"same-fiscal-id",part,scopedKeys)).rows.length,0);
   }
  }
  const result=await db.query<{local_module_id:string|null;parts:number}>(
   "select local_module_id,count(*)::int parts from public.pdv_sale_clips where sale_id='same-fiscal-id' group by local_module_id");
  assert.equal(result.rows.length,3);
  assert.deepEqual(result.rows.map(row=>row.parts),[2,2,2]);
 }finally{await db.close();}
});

test("both queue ingress paths and official reconciliation use the scoped conflict target",()=>{
 for(const [path,expected] of [
  ["app/api/agent/pdv/sale-clips/pending/route.ts",2],
  ["src/pdv-legal/sale-clip-reconciliation.ts",1],
 ] as const){
  const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  assert.equal(source.split('onConflict:"'+scopedKeys+'"').length-1,expected);
  assert.equal(source.includes('onConflict:"'+keys+'"'),false);
 }
});


test("official readers reject local-module media",()=>{
 for(const [path,predicate] of [
  ["src/daily-reports/data.ts",'.is("local_module_id",null).in("sale_id",batch.map(saleIdentity))'],
  ["src/pdv-legal/shared-counter-policy.ts",'.eq("id",s.sessionId).is("local_module_id",null)'],
  ["app/api/pdv/local-inference/route.ts",'.eq("agent_id",agent).is("local_module_id",null).in("zone_id",'],
 ] as const){
  const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  assert.ok(source.includes(predicate),path);
 }
});

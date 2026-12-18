import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import test from "node:test";
const migration = await readFile(new URL("../supabase/migrations/20261218202610_index_clip_requests_event_for_retention.sql", import.meta.url),"utf8");
test("event FK index preserves lookup and targeted cascade, including rollback", async () => {
const db = new PGlite();
const rows=async(q: string)=>(await db.query<Record<string, unknown>>(q)).rows;
try {
  await db.exec(`create table public.events(id uuid primary key, tenant int not null, expired boolean not null);
  create table public.clip_generation_requests (id int primary key, event_id uuid not null references public.events(id) on delete cascade, payload text not null);
  insert into events select md5(i::text)::uuid, case when i=1 then 1 else 2 end, i=1 from generate_series(1,40000) i;
  insert into clip_generation_requests select i,md5(i::text)::uuid,repeat(md5(i::text),20) from generate_series(1,40000) i;
  analyze public.clip_generation_requests;`);
  const q="select id, event_id from clip_generation_requests where event_id=md5('1')::uuid";
  const before=await rows(q);
  const planBefore=JSON.stringify(await rows("explain "+q)); assert.match(planBefore,/Seq Scan/);
  await db.exec("begin;"+migration+"commit;");
  const after=await rows(q); assert.deepEqual(after,before);
  const planAfter=JSON.stringify(await rows("explain "+q)); assert.match(planAfter,/clip_requests_event_idx/);
  const meta=await rows("select i.indisvalid, i.indisready, i.indisunique from pg_index i where i.indexrelid='public.clip_requests_event_idx'::regclass");
  assert.deepEqual(meta,[{indisvalid:true,indisready:true,indisunique:false}]);
  assert.equal((await rows("select count(*)::int as n from clip_generation_requests"))[0].n,40000);
  await db.exec("begin; delete from events where tenant=1 and expired;");
  assert.equal((await rows("select count(*)::int as n from clip_generation_requests"))[0].n,39999);
  assert.equal((await rows(q)).length,0);
  assert.equal((await rows("select count(*)::int as n from clip_generation_requests where event_id=md5('2')::uuid"))[0].n,1);
  await db.exec("rollback;");
  assert.deepEqual(await rows(q),before);
  await db.exec("drop index public.clip_requests_event_idx;");
  assert.deepEqual(await rows(q),before);
  assert.match(JSON.stringify(await rows("explain "+q)),/Seq Scan/);
  } finally {await db.close()}
});

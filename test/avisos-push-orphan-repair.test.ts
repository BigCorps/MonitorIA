import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const migration=readFileSync(new URL("../supabase/migrations/20261017190000_aviso_revoke_orphan_push_binding.sql",import.meta.url),"utf8");
test("orphan repair revokes only the specifically audited device-less VIP binding and is idempotent",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`create schema private; create table public.aviso_push_bindings(id uuid,origin text,device_id integer,revoked_at timestamptz); create table private.aviso_push_devices(origin text,device_id integer);
 insert into private.aviso_push_devices values ('https://vip.monitoria.cam',2);
 insert into public.aviso_push_bindings values ('50cdbec3-438a-4db7-81f4-1f776be7add0','https://vip.monitoria.cam',1,null),('00000000-0000-4000-8000-000000000002','https://vip.monitoria.cam',2,null),('00000000-0000-4000-8000-000000000003','https://monitoria.cam',3,null);`);
 await db.exec(migration);await db.exec(migration);
 const {rows}=await db.query<{id:string;revoked:boolean}>("select id,revoked_at is not null as revoked from public.aviso_push_bindings order by id");
 assert.deepEqual(rows,[{id:"00000000-0000-4000-8000-000000000002",revoked:false},{id:"00000000-0000-4000-8000-000000000003",revoked:false},{id:"50cdbec3-438a-4db7-81f4-1f776be7add0",revoked:true}]);
 await db.exec("insert into public.aviso_push_bindings values ('00000000-0000-4000-8000-000000000004','https://vip.monitoria.cam',4,null),('00000000-0000-4000-8000-000000000005','https://vip.monitoria.cam',5,null)");
 await db.exec(migration);
 assert.equal((await db.query<{n:number}>("select count(*)::integer as n from public.aviso_push_bindings where revoked_at is not null")).rows[0].n,1);
 }finally{await db.close();}
});

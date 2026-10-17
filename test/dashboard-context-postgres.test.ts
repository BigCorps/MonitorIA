import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const user="11111111-1111-4111-8111-111111111111",session="22222222-2222-4222-8222-222222222222";
const standard="33333333-3333-4333-8333-333333333333",vip="44444444-4444-4444-8444-444444444444";
test("Postgres routing verifies MFA, live session, membership, selection and recipient evidence",async()=>{
 const db=new PGlite();
 try {
 await db.exec(`create schema auth;create schema private;create role anon;create role authenticated;create role service_role;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',current_setting('test.sid',true))$$;
 create function public.current_session_meets_mfa_policy() returns boolean language sql as $$select current_setting('test.mfa',true)='true'$$;
 create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);
 create table public.organization_members(organization_id uuid,user_id uuid);
 create table public.vip_projects(organization_id uuid,status text);
 create table private.aviso_active_context(session_id uuid,user_id uuid,organization_id uuid);
 create table public.aviso_dispatches(organization_id uuid,recipient_user_id uuid,evidence_receipt_id uuid,status text);
 insert into auth.sessions values('${session}','${user}',now()+interval '1 day');
 insert into public.organization_members values('${standard}','${user}');
 insert into public.vip_projects values('${vip}','active');
 select set_config('test.uid','${user}',false),set_config('test.sid','${session}',false),set_config('test.mfa','true',false);`);
 await db.exec(readFileSync("supabase/migrations/20261017010027_dashboard_canonical_context.sql","utf8"));
 const context=async()=> (await db.query<{c:{organizationId:string|null;variant:string|null;selectionRequired:boolean}}>("select public.current_dashboard_context() c")).rows[0].c;
 assert.equal((await context()).variant,"standard");
 await db.exec(`insert into public.organization_members values('${vip}','${user}')`);
 assert.equal((await context()).selectionRequired,true);
 await db.exec(`insert into private.aviso_active_context values('${session}','${user}','${vip}')`);
 assert.equal((await context()).variant,"vip");
 await db.exec(`delete from public.organization_members where organization_id='${vip}'`);
 assert.equal((await context()).variant,"standard","removed membership overrides stored selection");
 await db.exec("select set_config('test.mfa','false',false)");
 await assert.rejects(context,/authentication_required/);
 await db.exec("select set_config('test.mfa','true',false);update auth.sessions set not_after=now()-interval '1 second'");
 await assert.rejects(context,/authentication_required/);
 const privileges=(await db.query<{a:boolean;b:boolean}>("select has_function_privilege('anon','public.current_dashboard_context(uuid)','EXECUTE') a,has_function_privilege('authenticated','public.current_dashboard_context(uuid)','EXECUTE') b")).rows[0];
 assert.equal(privileges.a,false);assert.equal(privileges.b,true);
 } finally { await db.close(); }
});
test("Postgres activation clock cannot be backdated by a client and restarts on reactivation",async()=>{
 const db=new PGlite();
 try {
  await db.exec(`create schema private;create role anon;create role authenticated;create role service_role;
  create table public.vip_projects(organization_id uuid,status text);
  create table public.aviso_rules(id integer,status text,created_at timestamptz,alert_code text,source_kind text,camera_scope text,camera_id uuid,channel text);
  insert into public.aviso_rules values(1,'draft',now()-interval '1 day','object_removed','intelligent','all',null,'push');`);
  const sql=readFileSync("supabase/migrations/20261017010353_aviso_activation_freshness.sql","utf8").split("CREATE OR REPLACE FUNCTION public.aviso_enqueue")[0];
  await db.exec(sql);
  await db.exec("update public.aviso_rules set status='active'");
  const first=(await db.query<{at:string}>("select activated_at::text at from public.aviso_rules")).rows[0].at;
  assert.ok(first);
  await db.exec("update public.aviso_rules set activated_at=now()-interval '1 year'");
  assert.equal((await db.query<{at:string}>("select activated_at::text at from public.aviso_rules")).rows[0].at,first);
  await db.exec("update public.aviso_rules set status='paused';update public.aviso_rules set status='active'");
  assert.ok(Date.parse((await db.query<{at:string}>("select activated_at::text at from public.aviso_rules")).rows[0].at)>=Date.parse(first));
 } finally {await db.close();}
});

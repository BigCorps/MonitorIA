import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
test("operator queue isolates roles, claims once, preserves revocations and shares pilot quota with real dispatches",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`CREATE SCHEMA private;CREATE SCHEMA auth;CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
 CREATE TABLE public.organizations(id uuid PRIMARY KEY);CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
 CREATE TABLE public.organization_members(organization_id uuid,user_id uuid);
 CREATE TABLE private.aviso_pilot_allowlist(organization_id uuid PRIMARY KEY,enabled boolean,max_daily_messages integer);
 CREATE TABLE private.aviso_runtime(singleton boolean,delivery_enabled boolean,global_daily_limit integer);
 CREATE TABLE public.aviso_push_bindings(app_id uuid,origin text,subscription_id uuid,external_alias text,user_id uuid,organization_id uuid,revoked_at timestamptz,expires_at timestamptz,created_at timestamptz);
 CREATE TABLE public.aviso_dispatches(organization_id uuid,created_at timestamptz DEFAULT clock_timestamp(),status text);
 CREATE FUNCTION private.require_monitoria_service_role() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF current_setting('test.role',true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role_required';END IF;END $$;
 INSERT INTO public.organizations VALUES('389ebb56-fe15-440c-8ae6-7adeae1547c2');
 INSERT INTO auth.users VALUES('6d3aae50-5ba3-4d84-962a-e520764712eb','ith.almeida@gmail.com');
 INSERT INTO public.organization_members SELECT o.id,u.id FROM public.organizations o,auth.users u;
 INSERT INTO private.aviso_pilot_allowlist SELECT id,true,3 FROM public.organizations;
 INSERT INTO private.aviso_runtime VALUES(true,true,3);
 INSERT INTO public.aviso_push_bindings SELECT '6857c8d2-8ed4-407c-962c-5ed295cebddd','https://vip.monitoria.cam','11111111-1111-4111-8111-111111111111','synthetic',u.id,o.id,NULL,clock_timestamp()+interval '1 day',clock_timestamp() FROM public.organizations o,auth.users u;`);
 await db.exec(readFileSync(new URL("../supabase/migrations/20261017125406_aviso_admin_push_test_queue.sql",import.meta.url),"utf8"));
 await assert.rejects(()=>db.query("select public.aviso_admin_push_test_claim()"),/service_role_required/);
 assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('authenticated','public.aviso_admin_push_test_claim()','execute') as ok")).rows[0].ok,false);
 await db.exec("select set_config('test.role','service_role',false)");
 await db.exec("INSERT INTO private.aviso_admin_push_tests(organization_id,user_id) SELECT o.id,u.id FROM public.organizations o,auth.users u");
 const claimed=(await db.query<{r:{id:string;bindings:unknown[]}}>("select public.aviso_admin_push_test_claim() as r")).rows[0].r;assert.equal(claimed.bindings.length,1);
 assert.equal((await db.query<{r:unknown}>("select public.aviso_admin_push_test_claim() as r")).rows[0].r,null);
 const reserve=()=>db.query<{ok:boolean}>("select public.aviso_admin_push_test_reserve($1,1,ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) as ok",[claimed.id]);
 await db.exec("UPDATE public.aviso_push_bindings SET revoked_at=clock_timestamp()");assert.equal((await reserve()).rows[0].ok,false);
 await db.exec("UPDATE public.aviso_push_bindings SET revoked_at=NULL");assert.equal((await reserve()).rows[0].ok,true);
 await db.exec("CREATE TRIGGER pilot_guard BEFORE INSERT ON public.aviso_dispatches FOR EACH ROW EXECUTE FUNCTION private.aviso_pilot_dispatch_guard(); INSERT INTO public.aviso_dispatches(organization_id,status) SELECT id,'accepted' FROM public.organizations; INSERT INTO public.aviso_dispatches(organization_id,status) SELECT id,'accepted' FROM public.organizations;");
 await assert.rejects(()=>db.exec("INSERT INTO public.aviso_dispatches(organization_id,status) SELECT id,'accepted' FROM public.organizations"),/aviso_pilot_daily_cap/);
 assert.equal((await reserve()).rows[0].ok,false);
 }finally{await db.close();}
});

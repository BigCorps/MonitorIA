import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
test("operator queue isolates roles, claims once, preserves revocations and shares pilot quota with real dispatches",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`CREATE SCHEMA private;CREATE SCHEMA auth;CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
 CREATE TABLE public.organizations(id uuid PRIMARY KEY);CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
 CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,not_after timestamptz,aal text);
 CREATE FUNCTION private.user_effective_mfa_required(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
 CREATE TABLE public.organization_members(organization_id uuid,user_id uuid);
 CREATE TABLE private.aviso_pilot_allowlist(organization_id uuid PRIMARY KEY,enabled boolean,max_daily_messages integer);
 CREATE TABLE private.aviso_runtime(singleton boolean,delivery_enabled boolean,global_daily_limit integer);
 CREATE TABLE public.aviso_push_bindings(app_id uuid,origin text,subscription_id uuid,external_alias text,user_id uuid,organization_id uuid,revoked_at timestamptz,expires_at timestamptz,created_at timestamptz,device_id uuid,generation integer);
 CREATE TABLE private.aviso_push_devices(origin text,device_id uuid,session_id uuid,user_id uuid,organization_id uuid,revoked_at timestamptz,expires_at timestamptz,generation integer);
 CREATE TABLE public.aviso_dispatches(organization_id uuid,created_at timestamptz DEFAULT clock_timestamp(),status text);
 CREATE FUNCTION private.require_monitoria_service_role() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF current_setting('test.role',true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role_required';END IF;END $$;
 INSERT INTO public.organizations VALUES('389ebb56-fe15-440c-8ae6-7adeae1547c2');
 INSERT INTO auth.users VALUES('6d3aae50-5ba3-4d84-962a-e520764712eb','ith.almeida@gmail.com');
 INSERT INTO public.organization_members SELECT o.id,u.id FROM public.organizations o,auth.users u;
 INSERT INTO private.aviso_pilot_allowlist SELECT id,true,3 FROM public.organizations;
 INSERT INTO private.aviso_runtime VALUES(true,true,3);
 INSERT INTO public.aviso_push_bindings SELECT '6857c8d2-8ed4-407c-962c-5ed295cebddd','https://vip.monitoria.cam','11111111-1111-4111-8111-111111111111','synthetic',u.id,o.id,NULL,clock_timestamp()+interval '1 day',clock_timestamp(),'22222222-2222-4222-8222-222222222222',1 FROM public.organizations o,auth.users u;
 INSERT INTO auth.sessions SELECT '33333333-3333-4333-8333-333333333333',id,NULL,'aal2' FROM auth.users;
 INSERT INTO private.aviso_push_devices SELECT b.origin,b.device_id,s.id,b.user_id,b.organization_id,NULL,b.expires_at,1 FROM public.aviso_push_bindings b,auth.sessions s;`);
 await db.exec(readFileSync(new URL("../supabase/migrations/20261017125406_aviso_admin_push_test_queue.sql",import.meta.url),"utf8"));
 await assert.rejects(()=>db.query("select public.aviso_admin_push_test_claim()"),/service_role_required/);
 assert.equal((await db.query<{ok:boolean}>("select has_function_privilege('authenticated','public.aviso_admin_push_test_claim()','execute') as ok")).rows[0].ok,false);
 await db.exec("select set_config('test.role','service_role',false)");
 await db.exec("INSERT INTO private.aviso_admin_push_tests(organization_id,user_id) SELECT o.id,u.id FROM public.organizations o,auth.users u");
 const claimed=(await db.query<{r:{id:string;bindings:unknown[]}}>("select public.aviso_admin_push_test_claim() as r")).rows[0].r;assert.equal(claimed.bindings.length,1);
 assert.equal((await db.query<{r:unknown}>("select public.aviso_admin_push_test_claim() as r")).rows[0].r,null);
 const reserve=()=>db.query<{ok:boolean}>("select public.aviso_admin_push_test_reserve($1,1,ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) as ok",[claimed.id]);
 await db.exec("UPDATE public.aviso_push_bindings SET revoked_at=clock_timestamp()");assert.equal((await reserve()).rows[0].ok,false);
 await db.exec("UPDATE public.aviso_push_bindings SET revoked_at=NULL;UPDATE private.aviso_push_devices SET revoked_at=clock_timestamp()");assert.equal((await reserve()).rows[0].ok,false);
 await db.exec("UPDATE private.aviso_push_devices SET revoked_at=NULL,generation=2");assert.equal((await reserve()).rows[0].ok,false);
 await db.exec("UPDATE private.aviso_push_devices SET generation=1;DELETE FROM public.organization_members");assert.equal((await reserve()).rows[0].ok,false);
 await db.exec("INSERT INTO public.organization_members SELECT o.id,u.id FROM public.organizations o,auth.users u;UPDATE auth.sessions SET aal='aal1'");assert.equal((await reserve()).rows[0].ok,false);
 await db.exec("UPDATE auth.sessions SET aal='aal2'");assert.equal((await reserve()).rows[0].ok,true);
 await db.exec("CREATE TRIGGER pilot_guard BEFORE INSERT ON public.aviso_dispatches FOR EACH ROW EXECUTE FUNCTION private.aviso_pilot_dispatch_guard(); INSERT INTO public.aviso_dispatches(organization_id,status) SELECT id,'accepted' FROM public.organizations; INSERT INTO public.aviso_dispatches(organization_id,status) SELECT id,'accepted' FROM public.organizations;");
 await assert.rejects(()=>db.exec("INSERT INTO public.aviso_dispatches(organization_id,status) SELECT id,'accepted' FROM public.organizations"),/aviso_pilot_daily_cap/);
 assert.equal((await reserve()).rows[0].ok,false);
 // Welcome is not backfilled from old bindings or permission alone.
 await db.exec("ALTER TABLE public.aviso_push_bindings ADD COLUMN last_validated_at timestamptz");
 await db.exec(readFileSync(new URL("../supabase/migrations/20261017130956_aviso_push_welcome_after_confirmation.sql",import.meta.url),"utf8"));
 const welcomeCount=async()=>Number((await db.query<{n:number}>("select count(*) as n from private.aviso_admin_push_tests where welcome_subscription_id is not null")).rows[0].n);
 assert.equal(await welcomeCount(),0);
 await db.exec("UPDATE public.aviso_push_bindings SET last_validated_at=clock_timestamp()");
 assert.equal(await welcomeCount(),1);
 await db.exec("UPDATE public.aviso_push_bindings SET last_validated_at=clock_timestamp()");
 assert.equal(await welcomeCount(),1); // reload/reconfirm never duplicates
 const welcome=(await db.query<{r:{kind:string;bindings:{subscription_id:string}[]}}>("select public.aviso_admin_push_test_claim() as r")).rows[0].r;
 assert.equal(welcome.kind,"welcome");assert.deepEqual(welcome.bindings.map(b=>b.subscription_id),["11111111-1111-4111-8111-111111111111"]);
 assert.equal((await db.query<{ok:boolean}>("select public.aviso_admin_push_test_reserve($1,1,ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) as ok",[(welcome as unknown as {id:string}).id])).rows[0].ok,false); // same daily cap applies
 await db.exec("UPDATE public.aviso_push_bindings SET revoked_at=clock_timestamp(),subscription_id='44444444-4444-4444-8444-444444444444',last_validated_at=clock_timestamp()");
 assert.equal(await welcomeCount(),1);
 // New paid-only quota migration preserves all historical rows and consent.
 await db.exec(`ALTER TABLE public.aviso_dispatches ADD COLUMN channel text DEFAULT 'sms',
 ADD COLUMN id uuid DEFAULT gen_random_uuid(), ADD COLUMN rule_id uuid, ADD COLUMN rule_ref_id uuid;
 CREATE TABLE public.aviso_rules(id uuid,channel text,daily_limit integer,monthly_credit_limit integer);
 CREATE TABLE public.aviso_organization_limits(organization_id uuid,daily_paid_message_cap integer,monthly_credit_cap integer);
 CREATE TABLE public.aviso_recipient_consents(id uuid);
 CREATE FUNCTION private.aviso_budget_time(uuid,timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT $2 $$;`);
 await db.exec(readFileSync(new URL("../supabase/migrations/20261017170500_aviso_paid_only_daily_quotas.sql",import.meta.url),"utf8"));
 await db.exec("UPDATE public.aviso_push_bindings SET revoked_at=NULL,subscription_id='11111111-1111-4111-8111-111111111111'");
 assert.equal((await db.query<{ok:boolean}>("select public.aviso_admin_push_test_reserve($1,1,ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) as ok",[(welcome as unknown as {id:string}).id])).rows[0].ok,true);
 await db.exec("INSERT INTO public.aviso_dispatches(organization_id,status,channel) SELECT o.id,'accepted','push' FROM public.organizations o,generate_series(1,12)");
 // Push and its welcome reserve no paid quota. Two prior SMS + one WhatsApp = 3.
 await db.exec("INSERT INTO public.aviso_dispatches(organization_id,status,channel) SELECT id,'accepted','whatsapp' FROM public.organizations");
 await assert.rejects(()=>db.exec("INSERT INTO public.aviso_dispatches(organization_id,status,channel) SELECT id,'accepted','sms' FROM public.organizations"),/aviso_pilot_daily_cap/);
 await db.exec("INSERT INTO public.aviso_dispatches(organization_id,status,channel) SELECT id,'accepted','push' FROM public.organizations");
 await assert.rejects(()=>db.exec("INSERT INTO public.aviso_dispatches(organization_id,status,channel) VALUES('99999999-9999-4999-8999-999999999999','accepted','push')"),/organization_not_authorized/);
 await db.exec("INSERT INTO public.aviso_rules VALUES('55555555-5555-4555-8555-555555555555','push',1,0); UPDATE public.aviso_dispatches SET rule_id='55555555-5555-4555-8555-555555555555',rule_ref_id='55555555-5555-4555-8555-555555555555' WHERE channel='push'");
 assert.equal((await db.query<{ok:boolean}>("select bool_and(private.aviso_budget_valid(id)) as ok from public.aviso_dispatches where channel='push'")).rows[0].ok,true);
 assert.equal((await db.query<{ok:boolean}>("select private.aviso_budget_valid('99999999-9999-4999-8999-999999999999') as ok")).rows[0].ok,false);
 assert.equal((await db.query<{n:number}>("select count(*) as n from private.aviso_admin_push_tests where welcome_subscription_id is not null")).rows[0].n,1);
 }finally{await db.close();}
});

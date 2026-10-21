import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const org="11111111-1111-4111-8111-111111111111",user="22222222-2222-4222-8222-222222222222",invoice="33333333-3333-4333-8333-333333333333",consent="44444444-4444-4444-8444-444444444444";
async function setup(){
 const db=new PGlite();
 await db.exec(`create schema private;create schema auth;create role anon;create role authenticated;create role service_role bypassrls;
 create function auth.jwt() returns jsonb language sql as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
 create function auth.uid() returns uuid language sql as $$select (auth.jwt()->>'sub')::uuid$$;
 create type public.organization_role as enum('owner','admin','operator','viewer');
 create table auth.users(id uuid primary key);
 create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
 create function public.current_session_meets_mfa_policy() returns boolean language sql as $$select auth.jwt()->>'aal'='aal2'$$;
 create table public.organizations(id uuid primary key,name text);
 create table public.organization_members(organization_id uuid,user_id uuid,role public.organization_role);
 create function private.has_org_role(o uuid,roles public.organization_role[]) returns boolean language sql as $$select exists(select 1 from public.organization_members where organization_id=o and user_id=auth.uid() and role=any(roles))$$;
 create table public.aviso_recipient_consents(id uuid primary key,organization_id uuid,user_id uuid,channel text,phone_e164 text,phone_verified_at timestamptz,consented_at timestamptz,revoked_at timestamptz);
 create table public.billing_invoices(id uuid primary key,organization_id uuid,invoice_number text,status text,metadata jsonb default '{}',service_period_start timestamptz,service_period_end timestamptz,due_at timestamptz,paid_at timestamptz,total_cents int);
 create table public.billing_invoice_items(invoice_id uuid,camera_id uuid,organization_id uuid,item_type text default 'camera_subscription');
 create table public.camera_subscriptions(organization_id uuid,camera_id uuid,cancel_at_period_end boolean);
 create table public.cameras(id uuid,organization_id uuid,name text,source_kind text);
 create table public.events(id uuid,organization_id uuid,camera_id uuid,started_at timestamptz,deleted_at timestamptz,expires_at timestamptz);
 create table public.capture_sessions(id uuid,organization_id uuid,camera_id uuid,started_at timestamptz,ended_at timestamptz,frames_observed bigint);
 create table public.camera_health_incidents(id uuid,organization_id uuid,camera_id uuid,first_observed_at timestamptz);
 insert into auth.users values('${user}');insert into auth.sessions values('${invoice}','${user}',null);insert into public.organizations values('${org}','Loja Centro');insert into public.organization_members values('${org}','${user}','owner');
 insert into public.aviso_recipient_consents values('${consent}','${org}','${user}','whatsapp','5511969955552',now(),now(),null);
 grant usage on schema public,auth,private to service_role,authenticated;
 grant select,insert,update,delete on all tables in schema public to service_role;
 grant select on public.organization_members to authenticated;
 `);
 await db.exec(readFileSync(new URL("../supabase/migrations/20261021170707_customer_service_journey.sql",import.meta.url),"utf8"));
 await db.exec(`set role service_role;set request.jwt.claims='{"role":"service_role"}';`);
 return db;
}
async function sqlValue(db:PGlite,sql:string,args:any[]=[]){return (await db.query<any>(sql,args)).rows[0]?.value;}
async function enroll(db:PGlite){await db.query("select public.customer_service_set_preferences($1,$2,true,true,'Ana')",[org,user]);}
async function bill(db:PGlite,offset=0){await db.query(`insert into public.billing_invoices(id,organization_id,invoice_number,status,metadata,service_period_start,service_period_end,due_at,total_cents) values($1,$2,'FAT-1','open','{"renewal":true}',now()+make_interval(days=>$3),now()+make_interval(days=>$3+30),now()+make_interval(days=>$3),3990)`,[invoice,org,offset]);await db.query("insert into public.billing_invoice_items(invoice_id,organization_id) values($1,$2)",[invoice,org]);}
test("D-5 and D0 deduplicate, preserve contracted due date after Pix expiry and stop after payment",async()=>{
 const db=await setup();try{
 await enroll(db);await bill(db,5);assert.equal(await sqlValue(db,"select public.customer_service_prepare_notifications() as value"),1);assert.equal(await sqlValue(db,"select public.customer_service_prepare_notifications() as value"),0);
 await db.exec(`update public.billing_invoices set due_at=null where id='${invoice}'`);
 assert.ok(await sqlValue(db,`select reminder_due_at as value from public.billing_invoices where id='${invoice}'`));
 const n=await sqlValue(db,"select id as value from public.customer_service_notifications");
 await db.exec(`update public.billing_invoices set status='paid',paid_at=now() where id='${invoice}'`);
 assert.equal(await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,org]),null);
 assert.equal(await sqlValue(db,"select status as value from public.customer_service_notifications"),"cancelled");
 }finally{await db.close();}
});
test("one-shot attempt, tenant mismatch, unknown result and settlement token",async()=>{
 const db=await setup();try{
 await enroll(db);await bill(db);await db.exec("select public.customer_service_prepare_notifications()");
 const n=await sqlValue(db,"select id as value from public.customer_service_notifications");
 assert.equal(await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,user]),null);
 const permit=await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,org]);assert.equal(permit.parameters[2],"39,90");assert.equal(permit.phone,"5511969955552");
 assert.equal(await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,org]),null);
 assert.equal(await sqlValue(db,"select public.customer_service_settle($1,$2,'accepted','wamid.test') as value",[n,org]),false);
 assert.equal(await sqlValue(db,"select public.customer_service_settle($1,$2,'unknown',null) as value",[n,permit.token]),true);
 assert.equal(await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,org]),null);
 }finally{await db.close();}
});
test("revoked consent, removed membership and disabled preferences cancel pending messages",async()=>{
 for(const mutation of [`update public.aviso_recipient_consents set revoked_at=now()`,`delete from public.organization_members`,`update public.customer_service_preferences set billing_enabled=false`]){
 const db=await setup();try{await enroll(db);await bill(db);await db.exec("select public.customer_service_prepare_notifications()");const n=await sqlValue(db,"select id as value from public.customer_service_notifications");await db.exec(mutation);assert.equal(await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,org]),null);assert.equal(await sqlValue(db,"select status as value from public.customer_service_notifications"),"cancelled");}finally{await db.close();}
 }
});
test("client grants cannot forge consent, reports or send permissions; RLS hides other organizations",async()=>{
 const db=await setup();try{
 await enroll(db);await db.exec(`insert into public.customer_service_reports(organization_id,kind,payload) values('${org}','activation','{}');reset role;set role authenticated;set request.jwt.claims='{"role":"authenticated","sub":"${user}","session_id":"${invoice}","aal":"aal2"}';`);
 assert.equal(await sqlValue(db,"select count(*)::int as value from public.customer_service_reports"),1);
 await assert.rejects(()=>db.exec("select public.customer_service_take(gen_random_uuid(),gen_random_uuid())"),/permission denied/);
 await assert.rejects(()=>db.exec(`update public.customer_service_preferences set billing_enabled=true`),/permission denied/);
 await db.exec(`set request.jwt.claims='{"role":"authenticated","sub":"${consent}","session_id":"${invoice}","aal":"aal2"}'`);
 assert.equal(await sqlValue(db,"select count(*)::int as value from public.customer_service_reports"),0);
 }finally{await db.close();}
});
test("weekly counts exclude local recordings, deleted/expired events and other organizations",async()=>{
 const db=await setup();try{
 await db.exec(`insert into public.cameras values('${invoice}','${org}','Entrada','live_camera'),('${consent}','${org}','Arquivo','local_recording');
 insert into public.events values(gen_random_uuid(),'${org}','${invoice}',now()-interval '1 day',null,now()+interval '1 day'),(gen_random_uuid(),'${org}','${invoice}',now()-interval '1 day',now(),now()+interval '1 day'),(gen_random_uuid(),'${org}','${invoice}',now()-interval '1 day',null,now()-interval '1 hour'),(gen_random_uuid(),'${user}','${invoice}',now()-interval '1 day',null,now()+interval '1 day');`);
 const counts=await sqlValue(db,"select public.customer_service_week_counts($1,now()-interval '7 days',now()) as value",[org]);assert.equal(counts.length,1);assert.equal(counts[0].events,1);assert.equal(counts[0].sessions,0);
 }finally{await db.close();}
});
test("renaming preserves pending work; opt-out/on only revives never-attempted preference cancellations",async()=>{
 const db=await setup();try{
 await enroll(db);await bill(db);await db.exec("select public.customer_service_prepare_notifications()");
 const n=await sqlValue(db,"select id as value from public.customer_service_notifications");
 await db.query("select public.customer_service_set_preferences($1,$2,true,true,'Novo nome')",[org,user]);
 assert.equal(await sqlValue(db,"select status as value from public.customer_service_notifications"),"pending");
 await db.query("select public.customer_service_set_preferences($1,$2,false,false,'Novo nome')",[org,user]);
 assert.equal(await sqlValue(db,"select status as value from public.customer_service_notifications"),"cancelled");
 await enroll(db);assert.equal(await sqlValue(db,"select status as value from public.customer_service_notifications"),"pending");
 const permit=await sqlValue(db,"select public.customer_service_take($1,$2) as value",[n,org]);assert.ok(permit);
 await db.query("select public.customer_service_settle($1,$2,'unknown',null)",[n,permit.token]);await enroll(db);
 assert.equal(await sqlValue(db,"select status as value from public.customer_service_notifications"),"unknown");
 }finally{await db.close();}
});
test("bounded enqueue progresses beyond the first page instead of starving later invoices",async()=>{
 const db=await setup();try{
 await enroll(db);
 await db.exec(`insert into public.billing_invoices(id,organization_id,invoice_number,status,service_period_start,service_period_end,due_at,total_cents)
 select gen_random_uuid(),'${org}','FAT-'||g,'open',now(),now()+interval '30 days',now(),3990 from generate_series(1,105)g;insert into public.billing_invoice_items(invoice_id,organization_id) select id,organization_id from public.billing_invoices`);
 assert.equal(await sqlValue(db,"select public.customer_service_prepare_notifications(100) as value"),100);
 assert.equal(await sqlValue(db,"select public.customer_service_prepare_notifications(100) as value"),5);
 assert.equal(await sqlValue(db,"select public.customer_service_prepare_notifications(100) as value"),0);
 }finally{await db.close();}
});
test("reports require current session and MFA even when a stale JWT still names an owner",async()=>{
 const db=await setup();try{
 await db.exec(`insert into public.customer_service_reports(organization_id,kind,payload) values('${org}','activation','{}');reset role;set role authenticated;set request.jwt.claims='{"role":"authenticated","sub":"${user}","session_id":"${invoice}","aal":"aal1"}'`);
 assert.equal(await sqlValue(db,"select count(*)::int as value from public.customer_service_reports"),0);
 await db.exec(`set request.jwt.claims='{"role":"authenticated","sub":"${user}","session_id":"${invoice}","aal":"aal2"}'`);
 assert.equal(await sqlValue(db,"select count(*)::int as value from public.customer_service_reports"),1);
 await db.exec(`reset role;delete from auth.sessions;set role authenticated;`);
 assert.equal(await sqlValue(db,"select count(*)::int as value from public.customer_service_reports"),0);
 }finally{await db.close();}
});
test("assistant credit purchases are not mislabeled as subscription payment reminders",async()=>{
 const db=await setup();try{await enroll(db);await bill(db);await db.exec("update public.billing_invoice_items set item_type='assistant_credit_pack'");assert.equal(await sqlValue(db,"select public.customer_service_prepare_notifications() as value"),0);}finally{await db.close();}
});

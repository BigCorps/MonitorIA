import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync("supabase/migrations/20261018222321_aviso_establishment_opened_bridge.sql", "utf8");
const read = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, "utf8");
const table = (sql: string, name: string) => sql.slice(sql.indexOf(`create table if not exists public.${name} (`), sql.indexOf("\n);", sql.indexOf(`create table if not exists public.${name} (`)) + 4);
const org = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
const camera = "33333333-3333-4333-8333-333333333333", site = "44444444-4444-4444-8444-444444444444";
const user = "55555555-5555-4555-8555-555555555555", session = "66666666-6666-4666-8666-666666666666";
const event = "77777777-7777-4777-8777-777777777777";
const rulePush = "88888888-8888-4888-8888-888888888888", ruleWa = "99999999-9999-4999-8999-999999999999";

async function fixture() {
  const db = new PGlite();
  await db.exec(`CREATE SCHEMA private; CREATE SCHEMA auth;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY);
    CREATE TABLE public.sites(id uuid PRIMARY KEY);
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE public.operational_insights(id uuid PRIMARY KEY);
    CREATE TABLE public.cameras(id uuid PRIMARY KEY,organization_id uuid,site_id uuid,operational_sessions_enabled boolean,session_min_confidence numeric,source_kind text);
    CREATE TABLE public.intelligent_alert_settings(organization_id uuid,enabled boolean,minimum_confidence numeric);
    CREATE TABLE public.camera_visual_entities(id uuid,organization_id uuid,camera_id uuid,enabled boolean,primary_operational_marker boolean,entity_type text,min_confidence numeric);
    CREATE TABLE public.visual_state_transitions(event_id uuid,entity_id uuid,organization_id uuid,camera_id uuid,site_id uuid,from_state text,to_state text,transition_kind text,confidence numeric,occurred_at timestamptz);
    CREATE TABLE public.events(id uuid PRIMARY KEY,organization_id uuid,camera_id uuid,operational_session_id uuid,ended_at timestamptz,deleted_at timestamptz,expires_at timestamptz);
    CREATE TABLE public.operational_alerts(id uuid,organization_id uuid,alert_code text,last_observed_at timestamptz,created_at timestamptz,updated_at timestamptz,camera_id uuid,status text);
    CREATE FUNCTION private.require_monitoria_service_role() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF current_setting('test.role',true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role_required'; END IF; END $$;
    CREATE FUNCTION private.aviso_lock_budget() RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION private.aviso_budget_time(uuid,timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT $2 $$;
    CREATE FUNCTION private.assistant_commercial_enforcement_enabled(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION private.user_effective_mfa_required(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION private.aviso_expected_push_origin(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'https://monitoria.cam'::text $$;
    CREATE TABLE private.aviso_runtime(singleton boolean,delivery_enabled boolean,paid_enabled boolean,global_daily_limit int);
    INSERT INTO private.aviso_runtime VALUES(true,false,false,0);
    CREATE TABLE private.aviso_pilot_allowlist(organization_id uuid PRIMARY KEY,enabled boolean,max_daily_messages int);
    CREATE TABLE public.aviso_rules(id uuid PRIMARY KEY,organization_id uuid,source_kind text,alert_code text CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN ('opening_late')),camera_scope text,camera_id uuid,channel text,status text,created_at timestamptz,activated_at timestamptz,updated_at timestamptz,daily_limit int,cooldown_minutes int,monthly_credit_limit int,CONSTRAINT aviso_code_kind CHECK(alert_code='opening_late'));
    CREATE TABLE public.aviso_rule_recipients(rule_id uuid,organization_id uuid,user_id uuid,revoked_at timestamptz);
    CREATE TABLE public.organization_members(organization_id uuid,user_id uuid);
    CREATE TABLE public.aviso_recipient_consents(id uuid,organization_id uuid,user_id uuid,channel text,revoked_at timestamptz,phone_verified_at timestamptz,consented_at timestamptz);
    CREATE TABLE public.aviso_organization_limits(organization_id uuid,daily_paid_message_cap int,monthly_credit_cap int);
    CREATE TABLE auth.sessions(id uuid,user_id uuid,not_after timestamptz,aal text);
    CREATE TABLE public.aviso_push_bindings(id uuid,organization_id uuid,origin text,user_id uuid,revoked_at timestamptz,expires_at timestamptz,device_id uuid,generation int,last_validated_at timestamptz);
    CREATE TABLE private.aviso_push_devices(origin text,device_id uuid,session_id uuid,user_id uuid,organization_id uuid,revoked_at timestamptz,generation int);
    CREATE TABLE public.aviso_dispatches(id uuid PRIMARY KEY,organization_id uuid,rule_id uuid,rule_ref_id uuid,source_kind text,source_id uuid,channel text,status text,recipient_user_id uuid,recipient_ref_id uuid,created_at timestamptz DEFAULT clock_timestamp(),UNIQUE(organization_id,rule_ref_id,source_kind,source_id,recipient_ref_id));
    CREATE FUNCTION private.test_recipient() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.recipient_ref_id:=NEW.recipient_user_id; RETURN NEW; END $$;
    CREATE TRIGGER recipient BEFORE INSERT ON public.aviso_dispatches FOR EACH ROW EXECUTE FUNCTION private.test_recipient();
    CREATE TABLE private.aviso_outbox(dispatch_id uuid,rule_revision timestamptz,source_revision timestamptz,evidence_ids uuid[],binding_id uuid,binding_generation int,consent_id uuid,expires_at timestamptz);
  `);
  const sessions = read("20260801193000_operational_sessions_v1");
  await db.exec(table(sessions, "operational_sessions") + table(sessions, "operational_session_outcomes"));
  await db.exec(table(read("20260808193000_phase12_launch_gate_intelligent_alerts"), "intelligent_alerts"));
  const engine = read("20261016235100_avisos_service_engine_rpcs_off");
  await db.exec(engine.slice(engine.indexOf("create or replace function private.aviso_source"), engine.indexOf("-- Every enqueue/claim")));
  await db.exec(engine.slice(engine.indexOf("create or replace function private.aviso_evidence_valid"), engine.indexOf("create or replace function private.aviso_revalidate")));
  const quota = read("20261017170500_aviso_paid_only_daily_quotas");
  await db.exec(quota.slice(quota.indexOf("CREATE OR REPLACE FUNCTION public.aviso_enqueue"), quota.indexOf("create or replace function private.aviso_budget_valid")));
  // Installed body deliberately contains live-camera filtering absent from the
  // original historical migration. Preserve this and all function settings/ACLs.
  await db.exec(`CREATE FUNCTION public.refresh_intelligent_alerts_v1() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $refresh$
    DECLARE v_now timestamptz:=clock_timestamp(); camera_count integer;
    BEGIN
      SELECT count(*) INTO camera_count FROM public.cameras source_camera WHERE source_camera.source_kind = 'live_camera';
      update public.intelligent_alerts set status = 'resolved', resolved_at = v_now,
        resolution_reason = 'condition_cleared'
      where status in ('open','acknowledged') and last_evaluated_at < v_now;
      RETURN jsonb_build_object('liveCameras',camera_count);
    END $refresh$;
    REVOKE ALL ON FUNCTION public.refresh_intelligent_alerts_v1() FROM PUBLIC,anon,authenticated;
    GRANT EXECUTE ON FUNCTION public.refresh_intelligent_alerts_v1() TO service_role;`);
  const originalRefresh=(await db.query<{definition:string}>("SELECT pg_get_functiondef('public.refresh_intelligent_alerts_v1()'::regprocedure) definition")).rows[0].definition;
  await db.exec(migration);
  const patchedRefresh=(await db.query<{definition:string}>("SELECT pg_get_functiondef('public.refresh_intelligent_alerts_v1()'::regprocedure) definition")).rows[0].definition;
  assert.equal(patchedRefresh.replace(" < v_now\n    and alert_code <> 'establishment_opened';"," < v_now;"),originalRefresh);
  assert.equal((await db.query<{ok:boolean}>("SELECT has_function_privilege('authenticated','public.refresh_intelligent_alerts_v1()','EXECUTE') ok")).rows[0].ok,false);
  await db.exec(`INSERT INTO public.organizations VALUES('${org}'),('${other}'); INSERT INTO public.sites VALUES('${site}');
    INSERT INTO public.cameras VALUES('${camera}','${org}','${site}',true,0.65,'live_camera');
    INSERT INTO auth.users VALUES('${user}'); INSERT INTO public.organization_members VALUES('${org}','${user}');
    INSERT INTO private.aviso_pilot_allowlist VALUES('${org}',true,3);
    INSERT INTO public.operational_sessions(id,organization_id,site_id,camera_id,session_type,status,started_at,last_event_at,ended_at,outcome_code,outcome_confidence)
      VALUES('${session}','${org}','${site}','${camera}','opening_procedure','completed',clock_timestamp()-interval '3 minutes',clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute','establishment_opened',0.9);
    INSERT INTO public.events VALUES('${event}','${org}','${camera}','${session}',clock_timestamp()-interval '1 minute',NULL,clock_timestamp()+interval '1 day');
    INSERT INTO public.camera_visual_entities VALUES('${session}','${org}','${camera}',true,true,'access_barrier',0.82);
    INSERT INTO public.visual_state_transitions VALUES('${event}','${session}','${org}','${camera}','${site}','closed','open','visible_transition',0.9,clock_timestamp()-interval '1 minute');
    INSERT INTO public.operational_session_outcomes(organization_id,session_id,outcome_code,description,confidence,evidence_event_ids,created_at)
      VALUES('${org}','${session}','establishment_opened','Abertura confirmada',0.9,ARRAY['${event}']::uuid[],clock_timestamp()-interval '1 minute');
    INSERT INTO public.aviso_rules SELECT r.id,'${org}','intelligent','establishment_opened','camera','${camera}',r.channel,'active',clock_timestamp()-interval '5 minutes',clock_timestamp()-interval '5 minutes',clock_timestamp(),3,5,r.budget
      FROM (VALUES('${rulePush}'::uuid,'push',0),('${ruleWa}'::uuid,'whatsapp',10)) r(id,channel,budget);
    INSERT INTO public.aviso_rule_recipients SELECT id,organization_id,'${user}',NULL FROM public.aviso_rules;
    INSERT INTO public.aviso_organization_limits VALUES('${org}',3,90);
    INSERT INTO public.aviso_recipient_consents VALUES(gen_random_uuid(),'${org}','${user}','whatsapp',NULL,clock_timestamp(),clock_timestamp());
    INSERT INTO auth.sessions VALUES('${user}','${user}',NULL,'aal2');
    INSERT INTO public.aviso_push_bindings VALUES('${user}','${org}','https://monitoria.cam','${user}',NULL,clock_timestamp()+interval '1 day','${user}',1,clock_timestamp());
    INSERT INTO private.aviso_push_devices VALUES('https://monitoria.cam','${user}','${user}','${user}','${org}',NULL,1);
    SELECT set_config('test.role','service_role',false);`);
  await db.exec(`ALTER TABLE public.events ADD COLUMN created_at timestamptz DEFAULT clock_timestamp()-interval '1 minute', ADD COLUMN site_id uuid DEFAULT '${site}', ADD COLUMN profile_id uuid DEFAULT '${user}', ADD COLUMN analyzed_payload jsonb DEFAULT '{"people":[{"apparentAgeGroup":"child","apparentAgeGroupConfidence":0.8}]}', ADD COLUMN requires_review boolean DEFAULT true;
    CREATE TABLE public.camera_profiles(id uuid,organization_id uuid,camera_id uuid,is_active boolean,monitoring_goals jsonb);
    INSERT INTO public.camera_profiles VALUES('${user}','${org}','${camera}',true,'["PROINF_CHILD_ADULT_CLASSIFICATION"]');`);
  await db.exec(read("20261019122648_aviso_closure_and_probable_child"));
  return db;
}


const count = async (db: PGlite, tableName = "intelligent_alerts") => Number((await db.query<{n:number}>(`SELECT count(*) n FROM public.${tableName}`)).rows[0].n);
const scan = (db: PGlite) => db.query<{result:{enqueued:number;skipped:number;off?:boolean}}>("SELECT public.aviso_scan() result");
const enable = (db: PGlite) => db.exec("UPDATE private.aviso_runtime SET delivery_enabled=true,paid_enabled=true,global_daily_limit=3");
async function closingFixture() {
 const db=await fixture();await enable(db);
 await db.exec("UPDATE public.aviso_rules SET alert_code='establishment_closed'; UPDATE public.operational_sessions SET session_type='closing_procedure',outcome_code='establishment_closed'; UPDATE public.operational_session_outcomes SET outcome_code='establishment_closed'; UPDATE public.visual_state_transitions SET from_state='open',to_state='closed'");
 return db;
}
async function childFixture() {
 const db=await fixture();await enable(db);
 await db.exec(`UPDATE public.aviso_rules SET status='draft' WHERE channel='whatsapp'; UPDATE public.aviso_rules SET alert_code='probable_child' WHERE channel='push'`);
 return db;
}

test("closing scanner freezes real closing evidence and lifetime session dedupe",async()=>{
 const db=await closingFixture();try{
  assert.equal((await scan(db)).rows[0].result.enqueued,2);
  assert.equal((await db.query<{alert_code:string}>("SELECT alert_code FROM public.intelligent_alerts")).rows[0].alert_code,'establishment_closed');
  assert.equal((await scan(db)).rows[0].result.enqueued,0);
  const second=(await db.query<{id:string}>(`INSERT INTO public.intelligent_alerts SELECT (jsonb_populate_record(NULL::public.intelligent_alerts,to_jsonb(a)||jsonb_build_object('id',gen_random_uuid(),'source_entity_id',gen_random_uuid(),'dedupe_key','second-closing'))).* FROM public.intelligent_alerts a RETURNING id`)).rows[0].id;
  await assert.rejects(()=>db.query("SELECT public.aviso_enqueue($1,$2,$3)",[rulePush,second,user]),/cooldown_active/);
  await db.exec("DELETE FROM public.intelligent_alerts WHERE dedupe_key='second-closing'");
  await db.exec("UPDATE public.intelligent_alerts SET status='resolved'");
  await scan(db);assert.equal(await count(db),1);
 }finally{await db.close();}
});
for(const [label,sql] of [
 ['first observation already closed',"UPDATE public.visual_state_transitions SET from_state=NULL,transition_kind='initial_observation'"],
 ['still closing',"UPDATE public.visual_state_transitions SET to_state='closing'"],
 ['recorded camera',"UPDATE public.cameras SET source_kind='recorded_video'"],
 ['wrong session',"UPDATE public.events SET operational_session_id=gen_random_uuid()"],
 ['stale transition',"UPDATE public.visual_state_transitions SET occurred_at=clock_timestamp()-interval '1 day'"],
 ['insufficient confidence',"UPDATE public.operational_session_outcomes SET confidence=.5"],
 ['activation after evidence',"UPDATE public.aviso_rules SET activated_at=clock_timestamp()"],
 ['global optout',`INSERT INTO public.intelligent_alert_settings VALUES('${org}',false,.65)`],
] as const) test(`closing blocks ${label}`,async()=>{
 const db=await closingFixture();try{await db.exec(sql);await scan(db);assert.equal(await count(db),0);assert.equal(await count(db,'aviso_dispatches'),0);}finally{await db.close();}
});

test("child scanner sends each distinct event, keeps human review and retries idempotently",async()=>{
 const db=await childFixture();try{
  assert.equal((await scan(db)).rows[0].result.enqueued,1);
  assert.equal((await scan(db)).rows[0].result.enqueued,0);
  await db.exec(`INSERT INTO public.events(id,organization_id,camera_id,operational_session_id,ended_at,expires_at) VALUES(gen_random_uuid(),'${org}','${camera}','${session}',clock_timestamp(),clock_timestamp()+interval '1 day')`);
  assert.equal((await scan(db)).rows[0].result.enqueued,1);
  assert.equal(await count(db,'aviso_dispatches'),2);
  assert.equal((await db.query<{n:number}>("SELECT count(*) n FROM public.events WHERE requires_review")).rows[0].n,2);
  await db.exec("SELECT public.refresh_intelligent_alerts_v1()");
  assert.equal((await db.query<{n:number}>("SELECT count(*) n FROM public.intelligent_alerts WHERE status='open'")).rows[0].n,2);
 }finally{await db.close();}
});
for(const [label,sql] of [
 ['classifier optout',"UPDATE public.camera_profiles SET monitoring_goals='[]'"],
 ['inactive profile',"UPDATE public.camera_profiles SET is_active=false"],
 ['adult',`UPDATE public.events SET analyzed_payload='{"people":[{"apparentAgeGroup":"adult","apparentAgeGroupConfidence":0.9}]}'`],
 ['unknown age',`UPDATE public.events SET analyzed_payload='{"people":[{"apparentAgeGroup":"unknown","apparentAgeGroupConfidence":0.9}]}'`],
 ['weak age',`UPDATE public.events SET analyzed_payload='{"people":[{"apparentAgeGroup":"child","apparentAgeGroupConfidence":0.59}]}'`],
 ['malformed age confidence',`UPDATE public.events SET analyzed_payload='{"people":[{"apparentAgeGroup":"child","apparentAgeGroupConfidence":"bad"}]}'`],
 ['out of range confidence',`UPDATE public.events SET analyzed_payload='{"people":[{"apparentAgeGroup":"child","apparentAgeGroupConfidence":5}]}'`],
 ['malformed people',`UPDATE public.events SET analyzed_payload='{"people":{}}'`],
 ['recorded camera',"UPDATE public.cameras SET source_kind='recorded_video'"],
 ['foreign event tenant',`UPDATE public.events SET organization_id='${other}'`],
 ['foreign profile tenant',`UPDATE public.camera_profiles SET organization_id='${other}'`],
 ['expired evidence',"UPDATE public.events SET expires_at=clock_timestamp()-interval '1 second'"],
 ['historical event',"UPDATE public.events SET ended_at=clock_timestamp()-interval '1 day'"],
 ['activation after evidence',"UPDATE public.aviso_rules SET activated_at=clock_timestamp()"],
 ['global optout',`INSERT INTO public.intelligent_alert_settings VALUES('${org}',false,.65)`],
 ['outside pilot',"UPDATE private.aviso_pilot_allowlist SET enabled=false"],
] as const) test(`child blocks ${label}`,async()=>{
 const db=await childFixture();try{await db.exec(sql);await scan(db);assert.equal(await count(db),0);assert.equal(await count(db,'aviso_dispatches'),0);}finally{await db.close();}
});

test("new bridges retain ACLs, normal cooldown, consent and device checks",async()=>{
 const db=await closingFixture();try{
  assert.equal((await db.query<{ok:boolean}>("SELECT has_function_privilege('authenticated','private.aviso_materialize_probable_children(integer)','EXECUTE') ok")).rows[0].ok,false);
  assert.equal((await db.query<{ok:boolean}>("SELECT has_function_privilege('authenticated','private.aviso_materialize_closings(integer)','EXECUTE') ok")).rows[0].ok,false);
  await db.exec("UPDATE public.aviso_recipient_consents SET revoked_at=clock_timestamp(); UPDATE public.aviso_push_bindings SET revoked_at=clock_timestamp()");
  assert.equal((await scan(db)).rows[0].result.enqueued,0);assert.equal(await count(db,'aviso_dispatches'),0);
  await assert.rejects(()=>db.exec("UPDATE public.aviso_rules SET alert_code='probable_child' WHERE channel='whatsapp'"),/aviso_probable_child_push_only/);
 }finally{await db.close();}
});

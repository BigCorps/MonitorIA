import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { processAvisoOnce } from "../src/avisos/processor";

// Send-time revalidation of private.aviso_pdv_paid_channels on the REAL installed
// claim/begin_send/cancel_unsent/reconcile/revalidate bodies (verbatim snapshot).
const read = (path: string) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/20261121120000_aviso_pdv_item_difference.sql");
const installed = read("test/fixtures/aviso-installed-rpcs-2026-11-21.sql");
const sendPath = read("test/fixtures/aviso-installed-send-rpcs-2026-11-21.sql");
const phase12 = read("supabase/migrations/20260808193000_phase12_launch_gate_intelligent_alerts.sql");
const alertsTable = phase12.slice(phase12.indexOf("create table if not exists public.intelligent_alerts ("),
  phase12.indexOf("\n);", phase12.indexOf("create table if not exists public.intelligent_alerts (")) + 4);

const org = "11111111-1111-4111-8111-111111111111";
const camera = "33333333-3333-4333-8333-333333333333", site = "44444444-4444-4444-8444-444444444444";
const zone = "55555555-5555-4555-8555-555555555555", user = "66666666-6666-4666-8666-666666666666";
const session = "77777777-7777-4777-8777-777777777777", app = "12121212-1212-4212-8212-121212121212";
const terminal = "FC77706E2048";

async function fixture() {
  const db = new PGlite();
  await db.exec(`CREATE SCHEMA private; CREATE SCHEMA auth;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY);
    CREATE TABLE public.sites(id uuid PRIMARY KEY,organization_id uuid,timezone text);
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE TABLE auth.sessions(id uuid,user_id uuid,not_after timestamptz,aal text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
    CREATE FUNCTION public.current_session_meets_mfa_policy() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE public.operational_insights(id uuid PRIMARY KEY);
    CREATE TABLE public.cameras(id uuid PRIMARY KEY,organization_id uuid,site_id uuid,pairing_status text);
    CREATE TABLE public.camera_entitlements(camera_id uuid,organization_id uuid,monitoring_allowed boolean,capture_ends_at timestamptz);
    CREATE TABLE public.camera_zones(id uuid PRIMARY KEY,organization_id uuid,name text);
    CREATE TABLE public.events(id uuid PRIMARY KEY,organization_id uuid,camera_id uuid,deleted_at timestamptz,expires_at timestamptz);
    CREATE TABLE public.operational_alerts(id uuid,organization_id uuid,alert_code text,last_observed_at timestamptz,created_at timestamptz,updated_at timestamptz,camera_id uuid,status text);
    CREATE TABLE public.organization_members(organization_id uuid,user_id uuid,role text);
    CREATE FUNCTION private.is_org_member(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE public.pdv_legal_sale_records(organization_id uuid,branch_code text,terminal_id text,sale_id text,opened_at timestamptz,received_at timestamptz,
      has_item_cancellation boolean NOT NULL DEFAULT false,is_reversed boolean NOT NULL DEFAULT false,has_payment_record boolean NOT NULL DEFAULT true,
      registered_units numeric NOT NULL,cancelled_units numeric NOT NULL DEFAULT 0,PRIMARY KEY(organization_id,branch_code,terminal_id,sale_id));
    CREATE TABLE public.pdv_sale_clips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,branch_code text,terminal_id text,sale_id text,camera_id uuid,zone_id uuid,
      part_index int,part_count int,status text,expires_at timestamptz,analysis_saved_at timestamptz,analysis_probable_items int,analysis_count_limited boolean);
    CREATE TABLE public.pdv_legal_camera_bindings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,camera_id uuid,branch_code text,terminal_id text,zone_id uuid,status text);
    CREATE TABLE public.pdv_legal_connections(organization_id uuid,status text);
    CREATE TABLE public.pdv_legal_read_budgets(organization_id uuid,enabled boolean);
    CREATE TABLE public.pdv_legal_sync_checkpoints(organization_id uuid,branch_code text,status text);
    CREATE TABLE public.pdv_customer_visibility_floors(organization_id uuid,visible_from timestamptz);
    CREATE FUNCTION private.require_monitoria_service_role() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF current_setting('test.role',true) IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role_required'; END IF; END $$;
    CREATE FUNCTION private.aviso_lock_budget() RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION private.aviso_budget_time(uuid,timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT $2 $$;
    CREATE FUNCTION private.aviso_budget_valid(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION private.assistant_commercial_enforcement_enabled(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION private.user_effective_mfa_required(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION private.aviso_expected_push_origin(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'https://monitoria.cam'::text $$;
    CREATE FUNCTION private.aviso_materialize_openings(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION private.aviso_materialize_closings(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION private.aviso_materialize_probable_children(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION private.aviso_self_rule_actor(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
    CREATE FUNCTION public.aviso_pilot_customer_ready(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    -- Credit ledger (reserve -> complete | release), as used by claim/reconcile.
    CREATE TABLE public.assistant_usage_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,request_key text UNIQUE,status text);
    CREATE FUNCTION private.reserve_assistant_interaction(p_org uuid,p_key text,p_actor_user_id uuid DEFAULT NULL,p_metadata jsonb DEFAULT '{}'::jsonb) RETURNS uuid
      LANGUAGE sql AS $$ INSERT INTO public.assistant_usage_events(organization_id,request_key,status) VALUES(p_org,p_key,'reserved') RETURNING id $$;
    CREATE FUNCTION private.complete_assistant_interaction(p_id uuid,p_metadata jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
      LANGUAGE sql AS $$ UPDATE public.assistant_usage_events SET status='completed' WHERE id=p_id AND status='reserved' RETURNING jsonb_build_object('success',true) $$;
    CREATE FUNCTION private.release_assistant_interaction(p_id uuid) RETURNS void
      LANGUAGE sql AS $$ UPDATE public.assistant_usage_events SET status='released' WHERE id=p_id AND status='reserved' $$;
    CREATE TABLE private.aviso_runtime(singleton boolean,delivery_enabled boolean,paid_enabled boolean);
    INSERT INTO private.aviso_runtime VALUES(true,true,true);
    CREATE TABLE public.aviso_rules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,name text,source_kind text,
      alert_code text CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN ('opening_late')),
      camera_scope text,camera_id uuid,channel text,status text,created_at timestamptz DEFAULT clock_timestamp(),activated_at timestamptz,
      updated_at timestamptz DEFAULT clock_timestamp(),daily_limit int DEFAULT 0,cooldown_minutes int DEFAULT 0,monthly_credit_limit int DEFAULT 0,
      CONSTRAINT aviso_code_kind CHECK(alert_code='opening_late'));
    CREATE TABLE public.aviso_rule_recipients(rule_id uuid,organization_id uuid,user_id uuid,revoked_at timestamptz);
    CREATE TABLE public.aviso_recipient_consents(id uuid,organization_id uuid,user_id uuid,channel text,revoked_at timestamptz,phone_verified_at timestamptz,consented_at timestamptz,phone_e164 text);
    CREATE TABLE public.aviso_organization_limits(organization_id uuid);
    CREATE TABLE public.aviso_push_bindings(id uuid,organization_id uuid,origin text,user_id uuid,revoked_at timestamptz,expires_at timestamptz,device_id uuid,generation int,last_validated_at timestamptz,
      subscription_id uuid DEFAULT gen_random_uuid(),app_id uuid DEFAULT '${app}');
    CREATE TABLE private.aviso_push_devices(origin text,device_id uuid,session_id uuid,user_id uuid,organization_id uuid,revoked_at timestamptz,generation int,
      app_id uuid DEFAULT '${app}',expires_at timestamptz DEFAULT now()+interval '1 day');
    CREATE TABLE public.aviso_dispatches(id uuid PRIMARY KEY,organization_id uuid,rule_id uuid,rule_ref_id uuid,source_kind text,source_id uuid,channel text,status text,
      recipient_user_id uuid,recipient_ref_id uuid,evidence_receipt_id uuid DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT clock_timestamp(),
      reason_code text,updated_at timestamptz,credit_usage_event_id uuid,provider_message_id text,
      UNIQUE(organization_id,rule_ref_id,source_kind,source_id,recipient_ref_id));
    CREATE FUNCTION private.test_recipient() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.recipient_ref_id:=NEW.recipient_user_id; RETURN NEW; END $$;
    CREATE TRIGGER recipient BEFORE INSERT ON public.aviso_dispatches FOR EACH ROW EXECUTE FUNCTION private.test_recipient();
    CREATE TABLE private.aviso_outbox(dispatch_id uuid,rule_revision timestamptz,source_revision timestamptz,evidence_ids uuid[],binding_id uuid,binding_generation int,consent_id uuid,
      expires_at timestamptz,outcome text,send_started_at timestamptz,claim_token uuid,claimed_at timestamptz,reconciled_at timestamptz,
      available_at timestamptz DEFAULT clock_timestamp()-interval '1 second',provider_receipt text);
    CREATE FUNCTION public.refresh_intelligent_alerts_v1() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $refresh$
    DECLARE v_now timestamptz:=clock_timestamp();
    BEGIN
      update public.intelligent_alerts set status = 'resolved', resolved_at = v_now
      where status in ('open','acknowledged') and last_evaluated_at < v_now
    and alert_code NOT IN ('establishment_opened','establishment_closed','probable_child');
      RETURN '{}'::jsonb;
    END $refresh$;
  `);
  await db.exec(alertsTable);
  await db.exec(installed);
  await db.exec(sendPath);
  await db.exec(migration);
  await db.exec(`
    INSERT INTO public.organizations VALUES('${org}');
    INSERT INTO public.sites VALUES('${site}','${org}','America/Sao_Paulo');
    INSERT INTO public.cameras VALUES('${camera}','${org}','${site}','paired');
    INSERT INTO public.camera_entitlements VALUES('${camera}','${org}',true,NULL);
    INSERT INTO public.camera_zones VALUES('${zone}','${org}','PDV direito');
    INSERT INTO public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id,status) VALUES('${org}','${camera}','37766','${terminal}','${zone}','draft');
    INSERT INTO public.pdv_legal_connections VALUES('${org}','paused');
    INSERT INTO public.pdv_legal_read_budgets VALUES('${org}',true);
    INSERT INTO public.pdv_legal_sync_checkpoints VALUES('${org}','37766','enabled');
    INSERT INTO auth.users VALUES('${user}');
    INSERT INTO public.organization_members VALUES('${org}','${user}','owner');
    INSERT INTO auth.sessions VALUES('${session}','${user}',NULL,'aal2');
    INSERT INTO public.aviso_push_bindings(id,organization_id,origin,user_id,revoked_at,expires_at,device_id,generation,last_validated_at)
      VALUES('${session}','${org}','https://monitoria.cam','${user}',NULL,now()+interval '1 day','${session}',1,now());
    INSERT INTO private.aviso_push_devices(origin,device_id,session_id,user_id,organization_id,revoked_at,generation)
      VALUES('https://monitoria.cam','${session}','${session}','${user}','${org}',NULL,1);
    INSERT INTO public.aviso_recipient_consents VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${org}','${user}','whatsapp',NULL,now()-interval '1 day',now()-interval '1 day','5511999990000'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','${org}','${user}','sms',NULL,now()-interval '1 day',now()-interval '1 day','5511988887777');
    SELECT set_config('test.role','service_role',false);
  `);
  await db.query("SELECT public.aviso_pdv_sync_authorization(true,$1::jsonb)", [JSON.stringify([{ organizationId: org, branchCode: "37766", terminalId: terminal }])]);
  return db;
}
let saleSeq = 0;
async function enqueueOne(db: PGlite, channel: "push" | "whatsapp" | "sms") {
  const ruleId = crypto.randomUUID(), saleId = "s" + (++saleSeq);
  await db.exec(`INSERT INTO public.aviso_rules(id,organization_id,name,source_kind,alert_code,camera_scope,camera_id,channel,status,activated_at)
      VALUES('${ruleId}','${org}','Diferença','intelligent','pdv_item_difference','all',NULL,'${channel}','active',clock_timestamp());
    INSERT INTO public.aviso_rule_recipients VALUES('${ruleId}','${org}','${user}',NULL);
    INSERT INTO public.pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id,opened_at,received_at,registered_units)
      VALUES('${org}','37766','${terminal}','${saleId}',now(),now()+interval '30 seconds',1);
    INSERT INTO public.pdv_sale_clips(organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,part_count,status,expires_at,analysis_saved_at,analysis_probable_items,analysis_count_limited)
      VALUES('${org}','37766','${terminal}','${saleId}','${camera}','${zone}',0,1,'ready',now()+interval '1 day',now()+interval '30 seconds',4,true);`);
  const scan = (await db.query<{ r: { enqueued: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.equal(scan.enqueued, 1, channel);
  return (await db.query<{ id: string }>(`SELECT id FROM public.aviso_dispatches WHERE rule_ref_id='${ruleId}'`)).rows[0]!.id;
}
const setSwitch = (db: PGlite, open: boolean) => db.exec(`UPDATE private.aviso_pdv_paid_channels SET enabled=${open}`);
const dispatch = async (db: PGlite, id: string) => (await db.query<{ status: string; reason_code: string | null; credit_usage_event_id: string | null }>(
  `SELECT status,reason_code,credit_usage_event_id FROM public.aviso_dispatches WHERE id='${id}'`)).rows[0]!;
const credits = async (db: PGlite) => (await db.query<{ status: string }>("SELECT status FROM public.assistant_usage_events ORDER BY status")).rows.map(r => r.status);
const claim = async (db: PGlite) => (await db.query<{ c: Record<string, unknown> | null }>("SELECT public.aviso_claim() c")).rows[0]!.c;

test("switch closed AFTER enqueue: WhatsApp/SMS are blocked at claim without reserving any credit", async () => {
  for (const channel of ["whatsapp", "sms"] as const) {
    const db = await fixture();
    await setSwitch(db, true);
    const id = await enqueueOne(db, channel);
    await setSwitch(db, false);
    const result = await claim(db);
    assert.equal(result?.blocked, true, channel);
    const row = await dispatch(db, id);
    assert.equal(row.status, "blocked");
    assert.equal(row.reason_code, "paid_channel_closed");
    assert.equal(row.credit_usage_event_id, null);
    assert.deepEqual(await credits(db), [], "no credit reserved");
    assert.equal(await claim(db), null, "nothing left to send");
  }
});

test("switch closed AFTER claim, BEFORE the provider call: no permit, reservation released, nothing new reserved", async () => {
  for (const channel of ["whatsapp", "sms"] as const) {
    const db = await fixture();
    await setSwitch(db, true);
    const id = await enqueueOne(db, channel);
    const claimed = await claim(db);
    assert.equal(claimed?.dispatchId, id);
    assert.deepEqual(await credits(db), ["reserved"]);
    await setSwitch(db, false);
    const permit = (await db.query<{ p: unknown }>(`SELECT public.aviso_begin_send('${id}','${claimed!.claimToken}') p`)).rows[0]!.p;
    assert.equal(permit, null, channel);
    // The worker cancels the unsent dispatch (same as processAvisoOnce on a NULL permit).
    await db.query(`SELECT public.aviso_cancel_unsent('${id}','${claimed!.claimToken}')`);
    assert.equal((await dispatch(db, id)).status, "refunded");
    assert.deepEqual(await credits(db), ["released"], "released once, never charged, nothing new reserved");
  }
});

test("already transmitted messages remain reconcilable after the switch is closed (accepted and unknown)", async () => {
  const db = await fixture();
  await setSwitch(db, true);
  const first = await enqueueOne(db, "whatsapp");
  const c1 = await claim(db);
  const permit = (await db.query<{ p: Record<string, unknown> | null }>(`SELECT public.aviso_begin_send('${first}','${c1!.claimToken}') p`)).rows[0]!.p;
  assert.equal(permit?.destination, "5511999990000");
  // Pause the first (already transmitted) rule so the next sale enqueues only SMS.
  await db.exec(`UPDATE public.aviso_rules SET status='paused' WHERE channel='whatsapp'`);
  const second = await enqueueOne(db, "sms");
  const c2 = await claim(db);
  assert.ok((await db.query<{ p: unknown }>(`SELECT public.aviso_begin_send('${second}','${c2!.claimToken}') p`)).rows[0]!.p);
  await setSwitch(db, false);
  // Provider accepted the WhatsApp: the credit is consumed exactly once.
  await db.query(`SELECT public.aviso_reconcile('${first}','${c1!.claimToken}','accepted','wamid.synthetic')`);
  assert.equal((await dispatch(db, first)).status, "accepted");
  // SMS outcome unknown, later resolved as accepted by the signed result.
  await db.query(`SELECT public.aviso_reconcile('${second}','${c2!.claimToken}','unknown')`);
  assert.equal((await dispatch(db, second)).status, "manual_review");
  await db.query(`SELECT public.aviso_reconcile('${second}','${c2!.claimToken}','accepted','sms-123')`);
  assert.equal((await dispatch(db, second)).status, "accepted");
  assert.deepEqual(await credits(db), ["completed", "completed"]);
  // Idempotent: a duplicate settlement never charges twice.
  await db.query(`SELECT public.aviso_reconcile('${first}','${c1!.claimToken}','accepted','wamid.synthetic')`);
  assert.deepEqual(await credits(db), ["completed", "completed"]);
});

test("Push and every other notice kind ignore the PDV paid switch", async () => {
  const db = await fixture();
  await setSwitch(db, false);
  const push = await enqueueOne(db, "push");
  const c = await claim(db);
  assert.equal(c?.dispatchId, push);
  const permit = (await db.query<{ p: Record<string, unknown> | null }>(`SELECT public.aviso_begin_send('${push}','${c!.claimToken}') p`)).rows[0]!.p;
  assert.equal(permit?.channel, "push");
  assert.ok(Array.isArray(permit?.pushDestinations));
  // A paid WhatsApp notice of ANOTHER kind is still claimed and sent with the switch closed.
  const ruleId = crypto.randomUUID(), alertId = crypto.randomUUID(), eventId = crypto.randomUUID();
  await db.exec(`INSERT INTO public.events VALUES('${eventId}','${org}','${camera}',NULL,now()+interval '1 day');
    INSERT INTO public.aviso_rules(id,organization_id,name,source_kind,alert_code,camera_scope,camera_id,channel,status,activated_at,created_at)
      VALUES('${ruleId}','${org}','Acesso','intelligent','restricted_access','all',NULL,'whatsapp','active',now()-interval '1 minute',now()-interval '1 minute');
    INSERT INTO public.aviso_rule_recipients VALUES('${ruleId}','${org}','${user}',NULL);
    INSERT INTO public.intelligent_alerts(id,organization_id,camera_id,alert_code,severity,dedupe_key,title,summary,confidence,reason,recommendation,evidence_event_ids,source_entity_type,source_entity_id,observed_at,last_observed_at)
      VALUES('${alertId}','${org}','${camera}','restricted_access','info','ra:1','Acesso','Resumo do acesso',0.9,'motivo','recomendação',ARRAY['${eventId}']::uuid[],'event','${eventId}',now(),now());`);
  const other = (await db.query<{ id: string }>(`SELECT public.aviso_enqueue('${ruleId}','${alertId}','${user}') id`)).rows[0]!.id;
  const c2 = await claim(db);
  assert.equal(c2?.dispatchId, other);
  assert.ok((await db.query<{ p: unknown }>(`SELECT public.aviso_begin_send('${other}','${c2!.claimToken}') p`)).rows[0]!.p);
  assert.deepEqual(await credits(db), ["reserved"]);
});

// Real worker over PGlite: named-argument RPC adapter, like PostgREST.
function rpcAdapter(db: PGlite, after?: (name: string) => Promise<void>) {
  return { async rpc(name: string, args?: Record<string, unknown>) {
    const entries = Object.entries(args ?? {});
    const sql = `SELECT public.${name}(${entries.map(([k], i) => `${k} => $${i + 1}`).join(",")}) AS r`;
    try {
      const data = (await db.query<{ r: unknown }>(sql, entries.map(([, v]) => v))).rows[0]!.r;
      await after?.(name);
      return { data, error: null };
    } catch (error) { return { data: null, error }; }
  } };
}

test("real worker: switch closed between claim and send never calls the provider and releases the credit", async () => {
  for (const channel of ["whatsapp", "sms"] as const) {
    const db = await fixture();
    await setSwitch(db, true);
    const id = await enqueueOne(db, channel);
    let providerCalls = 0;
    const transport = { send: async () => { providerCalls++; return { outcome: "accepted" as const, receipt: "x" }; } };
    const result = await processAvisoOnce({ db: rpcAdapter(db, async name => { if (name === "aviso_claim") await setSwitch(db, false); }),
      gates: { worker: true, delivery: true }, transports: { [channel]: transport } });
    assert.equal(result.status, "cancelled", channel);
    assert.equal(providerCalls, 0);
    assert.equal((await dispatch(db, id)).status, "refunded");
    assert.deepEqual(await credits(db), ["released"]);
  }
});

test("definitive rejection after transmission is still released with the switch closed", async () => {
  const db = await fixture();
  await setSwitch(db, true);
  const id = await enqueueOne(db, "whatsapp");
  const c = await claim(db);
  assert.ok((await db.query<{ p: unknown }>(`SELECT public.aviso_begin_send('${id}','${c!.claimToken}') p`)).rows[0]!.p);
  await setSwitch(db, false);
  await db.query(`SELECT public.aviso_reconcile('${id}','${c!.claimToken}','rejected','meta:rejected')`);
  assert.equal((await dispatch(db, id)).status, "refunded");
  assert.deepEqual(await credits(db), ["released"]);
});

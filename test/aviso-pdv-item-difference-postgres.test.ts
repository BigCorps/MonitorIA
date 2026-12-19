import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const read = (path: string) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/20261121120000_aviso_pdv_item_difference.sql");
const installed = read("test/fixtures/aviso-installed-rpcs-2026-11-21.sql");
const phase12 = read("supabase/migrations/20260808193000_phase12_launch_gate_intelligent_alerts.sql");
const alertsTable = phase12.slice(phase12.indexOf("create table if not exists public.intelligent_alerts ("),
  phase12.indexOf("\n);", phase12.indexOf("create table if not exists public.intelligent_alerts (")) + 4);

const org = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
const camera = "33333333-3333-4333-8333-333333333333", otherCamera = "33333333-3333-4333-8333-3333333333bb";
const site = "44444444-4444-4444-8444-444444444444", zone = "55555555-5555-4555-8555-555555555555";
const user = "66666666-6666-4666-8666-666666666666", session = "77777777-7777-4777-8777-777777777777";
const rule = "88888888-8888-4888-8888-888888888888", otherRule = "88888888-8888-4888-8888-8888888888bb";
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
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('session_id',current_setting('test.session',true)) $$;
    CREATE FUNCTION public.current_session_meets_mfa_policy() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE public.operational_insights(id uuid PRIMARY KEY);
    CREATE TABLE public.cameras(id uuid PRIMARY KEY,organization_id uuid,site_id uuid,pairing_status text);
    CREATE TABLE public.camera_entitlements(camera_id uuid,organization_id uuid,monitoring_allowed boolean,capture_ends_at timestamptz);
    CREATE TABLE public.camera_zones(id uuid PRIMARY KEY,organization_id uuid,name text);
    CREATE TABLE public.events(id uuid PRIMARY KEY,organization_id uuid,camera_id uuid,deleted_at timestamptz,expires_at timestamptz);
    CREATE TABLE public.operational_alerts(id uuid,organization_id uuid,alert_code text,last_observed_at timestamptz,created_at timestamptz,updated_at timestamptz,camera_id uuid,status text);
    CREATE TABLE public.organization_members(organization_id uuid,user_id uuid,role text);
    CREATE FUNCTION private.is_org_member(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM public.organization_members WHERE organization_id=$1 AND user_id=auth.uid()) $$;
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
    CREATE FUNCTION private.assistant_commercial_enforcement_enabled(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION private.user_effective_mfa_required(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION private.aviso_expected_push_origin(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'https://monitoria.cam'::text $$;
    CREATE FUNCTION private.aviso_materialize_openings(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION private.aviso_materialize_closings(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION private.aviso_materialize_probable_children(integer) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
    CREATE FUNCTION private.aviso_self_rule_actor(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT auth.uid() $$;
    CREATE FUNCTION public.aviso_pilot_customer_ready(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE TABLE private.aviso_runtime(singleton boolean,delivery_enabled boolean,paid_enabled boolean);
    INSERT INTO private.aviso_runtime VALUES(true,false,false);
    CREATE TABLE public.aviso_rules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,name text,source_kind text,
      alert_code text CONSTRAINT aviso_rules_alert_code_check CHECK(alert_code IN ('opening_late')),
      camera_scope text,camera_id uuid,channel text,status text,created_at timestamptz DEFAULT clock_timestamp(),activated_at timestamptz,
      updated_at timestamptz DEFAULT clock_timestamp(),daily_limit int DEFAULT 0,cooldown_minutes int DEFAULT 0,monthly_credit_limit int DEFAULT 0,
      CONSTRAINT aviso_code_kind CHECK(alert_code='opening_late'));
    CREATE TABLE public.aviso_rule_recipients(rule_id uuid,organization_id uuid,user_id uuid,revoked_at timestamptz);
    CREATE TABLE public.aviso_recipient_consents(id uuid,organization_id uuid,user_id uuid,channel text,revoked_at timestamptz,phone_verified_at timestamptz,consented_at timestamptz);
    CREATE TABLE public.aviso_organization_limits(organization_id uuid);
    CREATE TABLE public.aviso_push_bindings(id uuid,organization_id uuid,origin text,user_id uuid,revoked_at timestamptz,expires_at timestamptz,device_id uuid,generation int,last_validated_at timestamptz);
    CREATE TABLE private.aviso_push_devices(origin text,device_id uuid,session_id uuid,user_id uuid,organization_id uuid,revoked_at timestamptz,generation int);
    CREATE TABLE public.aviso_dispatches(id uuid PRIMARY KEY,organization_id uuid,rule_id uuid,rule_ref_id uuid,source_kind text,source_id uuid,channel text,status text,
      recipient_user_id uuid,recipient_ref_id uuid,evidence_receipt_id uuid DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT clock_timestamp(),
      UNIQUE(organization_id,rule_ref_id,source_kind,source_id,recipient_ref_id));
    CREATE FUNCTION private.test_recipient() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.recipient_ref_id:=NEW.recipient_user_id; RETURN NEW; END $$;
    CREATE TRIGGER recipient BEFORE INSERT ON public.aviso_dispatches FOR EACH ROW EXECUTE FUNCTION private.test_recipient();
    CREATE TABLE private.aviso_outbox(dispatch_id uuid,rule_revision timestamptz,source_revision timestamptz,evidence_ids uuid[],binding_id uuid,binding_generation int,consent_id uuid,
      expires_at timestamptz,outcome text,send_started_at timestamptz);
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
  await db.exec(migration);
  await db.exec(`
    INSERT INTO public.organizations VALUES('${org}'),('${other}');
    INSERT INTO public.sites VALUES('${site}','${org}','America/Sao_Paulo');
    INSERT INTO public.cameras VALUES('${camera}','${org}','${site}','paired'),('${otherCamera}','${other}',NULL,'paired');
    INSERT INTO public.camera_entitlements VALUES('${camera}','${org}',true,NULL),('${otherCamera}','${other}',true,NULL);
    INSERT INTO public.camera_zones VALUES('${zone}','${org}','PDV direito');
    INSERT INTO public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id,status)
      VALUES('${org}','${camera}','37766','${terminal}','${zone}','draft');
    INSERT INTO public.pdv_legal_connections VALUES('${org}','paused'),('${other}','paused');
    INSERT INTO public.pdv_legal_read_budgets VALUES('${org}',true),('${other}',true);
    INSERT INTO public.pdv_legal_sync_checkpoints VALUES('${org}','37766','enabled'),('${other}','37766','enabled');
    INSERT INTO auth.users VALUES('${user}');
    INSERT INTO public.organization_members VALUES('${org}','${user}','owner');
    INSERT INTO auth.sessions VALUES('${session}','${user}',NULL,'aal2');
    INSERT INTO public.aviso_push_bindings VALUES('${session}','${org}','https://monitoria.cam','${user}',NULL,now()+interval '1 day','${session}',1,now());
    INSERT INTO private.aviso_push_devices VALUES('https://monitoria.cam','${session}','${session}','${user}','${org}',NULL,1);
  `);
  // Default: the Avisos cron published the server-environment authorization.
  await authorize(db, true, [{ organizationId: org, branchCode: "37766", terminalId: terminal }]);
  return db;
}
async function authorize(db: PGlite, enabled: boolean, terminals: unknown[]) {
  await db.exec("SELECT set_config('test.role','service_role',false)");
  await db.query("SELECT public.aviso_pdv_sync_authorization($1,$2::jsonb)", [enabled, JSON.stringify(terminals)]);
}
const asService = (db: PGlite) => db.exec("SELECT set_config('test.role','service_role',false)");
async function sale(db: PGlite, input: {
  id: string; units: number; seen: number | null; ageMinutes?: number; analysisAgeMinutes?: number;
  cancelled?: number; reversed?: boolean; payment?: boolean; parts?: number; expired?: boolean;
  limited?: boolean; organization?: string; cameraId?: string;
}) {
  const o = input.organization ?? org, cam = input.cameraId ?? camera;
  const age = input.ageMinutes ?? 2, analysisAge = input.analysisAgeMinutes ?? 1;
  await db.exec(`INSERT INTO public.pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id,opened_at,received_at,
      has_item_cancellation,is_reversed,has_payment_record,registered_units,cancelled_units)
    VALUES('${o}','37766','${terminal}','${input.id}',now()-interval '${age + 1} minutes',now()-interval '${age} minutes',
      ${(input.cancelled ?? 0) > 0},${input.reversed ?? false},${input.payment ?? true},${input.units},${input.cancelled ?? 0})`);
  for (let part = 0; part < (input.parts ?? 1); part++)
    await db.exec(`INSERT INTO public.pdv_sale_clips(organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,part_count,status,
        expires_at,analysis_saved_at,analysis_probable_items,analysis_count_limited)
      VALUES('${o}','37766','${terminal}','${input.id}','${cam}','${zone}',${part},${input.parts ?? 1},'ready',
        now()+interval '${input.expired ? "-1 minute" : "1 day"}',now()-interval '${analysisAge} minutes',
        ${input.seen === null ? "NULL" : input.seen},${input.limited ?? true})`);
}
async function alerts(db: PGlite) {
  return (await db.query<{ summary: string; condition: Record<string, unknown>; organization_id: string; evidence_event_ids: string[] }>(
    "SELECT summary,condition,organization_id,evidence_event_ids FROM public.intelligent_alerts WHERE alert_code='pdv_item_difference' ORDER BY created_at")).rows;
}
async function activeRule(db: PGlite, id = rule, channel = "push", extra = "") {
  await db.exec(`UPDATE private.aviso_runtime SET delivery_enabled=true;
    INSERT INTO public.aviso_rules(id,organization_id,name,source_kind,alert_code,camera_scope,camera_id,channel,status,activated_at${extra ? ",daily_limit" : ""})
    VALUES('${id}','${org}','Diferença no caixa','intelligent','pdv_item_difference','all',NULL,'${channel}','active',clock_timestamp()${extra ? "," + extra : ""});
    INSERT INTO public.aviso_rule_recipients VALUES('${id}','${org}','${user}',NULL);`);
}

test("PDV notice is OFF without delivery gate and without a voluntary active rule", async () => {
  const db = await fixture(); await asService(db);
  await sale(db, { id: "1611213617", units: 1, seen: 4, ageMinutes: -1 });
  assert.equal((await db.query<{ n: number }>("SELECT private.aviso_materialize_pdv_item_differences(50) n")).rows[0]!.n, 0);
  await db.exec("UPDATE private.aviso_runtime SET delivery_enabled=true");
  assert.equal((await db.query<{ n: number }>("SELECT private.aviso_materialize_pdv_item_differences(50) n")).rows[0]!.n, 0);
  assert.equal((await alerts(db)).length, 0);
  await db.exec("SELECT set_config('test.role','anon',false)");
  await assert.rejects(db.query("SELECT private.aviso_materialize_pdv_item_differences(50)"), /service_role_required/);
});

test("only a visual estimate GREATER than fiscal units, after activation, creates exactly one notice", async () => {
  const db = await fixture(); await asService(db);
  await sale(db, { id: "before-activation", units: 1, seen: 4, ageMinutes: 5 });
  await activeRule(db);
  // Sales received AFTER the rule activation (negative age = slightly in the future of activation).
  await sale(db, { id: "1611213617", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "fewer", units: 5, seen: 2, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "equal", units: 3, seen: 3, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "reversed", units: 1, seen: 4, reversed: true, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "no-payment", units: 1, seen: 4, payment: false, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "two-parts", units: 1, seen: 4, parts: 2, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "expired-video", units: 1, seen: 4, expired: true, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "no-count", units: 1, seen: null, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "cancel-covered", units: 1, seen: 3, cancelled: 2, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "other-org", units: 1, seen: 9, organization: other, cameraId: otherCamera, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await db.query("SELECT private.aviso_materialize_pdv_item_differences(50)");
  await db.query("SELECT private.aviso_materialize_pdv_item_differences(50)");
  const rows = await alerts(db);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!.organization_id, org);
  assert.deepEqual(rows[0]!.evidence_event_ids, []);
  assert.match(rows[0]!.summary, /^Possível inconsistência — revisar vídeo\. PDV direito · \d{2}\/\d{2} \d{2}:\d{2}\. Caixa: 1 unidade registrada\. IA: até 4 possíveis produtos observados\. A estimativa visual é parcial e não comprova diferença\.$/);
  assert.doesNotMatch(rows[0]!.summary, /fraude|furto|irregularidade comprovada/i);
  assert.equal(rows[0]!.condition.additionalModelCalls, 0);
  assert.equal(rows[0]!.condition.fiscalUnits, 1);
  assert.equal(rows[0]!.condition.possibleItems, 4);
  // Cancelled units are tolerated: 4 seen > 1 net + 2 cancelled.
  await sale(db, { id: "cancel-exceeds", units: 1, seen: 4, cancelled: 2, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await db.query("SELECT private.aviso_materialize_pdv_item_differences(50)");
  const withCancel = await alerts(db);
  assert.equal(withCancel.length, 2);
  assert.match(withCancel[1]!.summary, /item cancelado/);
});

test("ambiguous terminal binding fails closed; refresh never resolves the notice", async () => {
  const db = await fixture(); await asService(db);
  await activeRule(db);
  await db.exec(`INSERT INTO public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id,status)
    VALUES('${org}','${camera}','37766','${terminal.toLowerCase()}','${zone}','draft')`);
  await sale(db, { id: "dup-binding", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await db.query("SELECT private.aviso_materialize_pdv_item_differences(50)");
  assert.equal((await alerts(db)).length, 0);
  await db.exec(`DELETE FROM public.pdv_legal_camera_bindings WHERE terminal_id='${terminal.toLowerCase()}'`);
  await db.query("SELECT private.aviso_materialize_pdv_item_differences(50)");
  assert.equal((await alerts(db)).length, 1);
  await db.query("SELECT public.refresh_intelligent_alerts_v1()");
  assert.equal((await db.query<{ status: string }>("SELECT status FROM public.intelligent_alerts")).rows[0]!.status, "open");
});

test("scan enqueues once per sale and recipient, with clip-based evidence, receipt link and Push detail", async () => {
  const db = await fixture(); await asService(db);
  await activeRule(db);
  await sale(db, { id: "1611213617", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  const first = (await db.query<{ r: { enqueued: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.equal(first.enqueued, 1);
  const second = (await db.query<{ r: { enqueued: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.equal(second.enqueued, 0);
  const dispatches = (await db.query<{ id: string; evidence_receipt_id: string; source_id: string }>(
    "SELECT id,evidence_receipt_id,source_id FROM public.aviso_dispatches")).rows;
  assert.equal(dispatches.length, 1);
  const permit = (await db.query<{ p: Record<string, unknown> }>(`SELECT public.aviso_begin_send('${dispatches[0]!.id}',gen_random_uuid()) p`)).rows[0]!.p;
  assert.equal(permit.alertCode, "pdv_item_difference");
  assert.equal(permit.detail, "Revisar vídeo; estimativa que não comprova diferença. PDV direito · " +
    String(permit.detail).match(/\d{2}:\d{2}/)?.[0] + ": caixa 1 un., IA até 4 possíveis produtos.");
  assert.ok(String(permit.detail).length < 200);
  assert.doesNotMatch(String(permit.detail), /1611213617|R\$/);

  await db.exec(`UPDATE public.aviso_dispatches SET status='accepted';
    SELECT set_config('test.uid','${user}',false); SELECT set_config('test.session','${session}',false);`);
  const receipt = (await db.query<{ r: Record<string, unknown> | null }>(
    `SELECT public.aviso_evidence_receipt('${dispatches[0]!.evidence_receipt_id}','${org}') r`)).rows[0]!.r;
  assert.deepEqual(receipt?.eventIds, []);
  assert.deepEqual({ ...(receipt?.pdvSale as Record<string, unknown>), receivedAt: undefined },
    { branchCode: "37766", terminalId: terminal, saleId: "1611213617", receivedAt: undefined });
  // Another organization cannot open the receipt.
  assert.equal((await db.query<{ r: unknown }>(
    `SELECT public.aviso_evidence_receipt('${dispatches[0]!.evidence_receipt_id}','${other}') r`)).rows[0]!.r, null);
  // When the video expires the evidence and the receipt become unavailable.
  await db.exec("UPDATE public.pdv_sale_clips SET expires_at=now()-interval '1 second'");
  assert.equal((await db.query<{ ok: boolean }>(
    `SELECT private.aviso_evidence_valid('intelligent','${dispatches[0]!.source_id}','${org}','${camera}') ok`)).rows[0]!.ok, false);
  assert.equal((await db.query<{ r: unknown }>(
    `SELECT public.aviso_evidence_receipt('${dispatches[0]!.evidence_receipt_id}','${org}') r`)).rows[0]!.r, null);
});

test("existing limits and paid gates still apply: daily limit and paid channels without paid gate", async () => {
  const db = await fixture(); await asService(db);
  await activeRule(db, rule, "push", "1");
  await activeRule(db, otherRule, "whatsapp");
  await sale(db, { id: "a", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await sale(db, { id: "b", units: 2, seen: 5, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  const result = (await db.query<{ r: { enqueued: number; skipped: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  // Push: only one of two sales (daily_limit=1). WhatsApp: paid delivery OFF => no dispatch, no credit.
  assert.equal(result.enqueued, 1);
  assert.equal(result.skipped, 3);
  const rows = (await db.query<{ channel: string }>("SELECT channel FROM public.aviso_dispatches")).rows;
  assert.deepEqual(rows.map(r => r.channel), ["push"]);
});

test("Push, WhatsApp and SMS: one dispatch per channel and sale, paid only with verified consent", async () => {
  const db = await fixture(); await asService(db);
  const smsRule = "88888888-8888-4888-8888-8888888888cc";
  await activeRule(db, rule, "push");
  await activeRule(db, otherRule, "whatsapp");
  await activeRule(db, smsRule, "sms");
  await db.exec("UPDATE private.aviso_runtime SET paid_enabled=true");
  // Coordinated release: paid channels of this kind open only after minhAi is live.
  await db.exec("UPDATE private.aviso_pdv_paid_channels SET enabled=true");
  // Verified WhatsApp consent only: SMS has no consent yet.
  await db.exec(`INSERT INTO public.aviso_recipient_consents VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${org}','${user}','whatsapp',NULL,now()-interval '1 day',now()-interval '1 day')`);
  await sale(db, { id: "three-channels", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  const first = (await db.query<{ r: { enqueued: number; skipped: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.deepEqual(first, { enqueued: 2, skipped: 1 }, "SMS skipped: consent_missing");
  await db.exec(`INSERT INTO public.aviso_recipient_consents VALUES('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','${org}','${user}','sms',NULL,now()-interval '1 day',now()-interval '1 day')`);
  const second = (await db.query<{ r: { enqueued: number; skipped: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.equal(second.enqueued, 1);
  const third = (await db.query<{ r: { enqueued: number; skipped: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.equal(third.enqueued, 0, "never duplicated");
  const rows = (await db.query<{ channel: string; consent_id: string | null; binding_id: string | null }>(
    `SELECT d.channel,o.consent_id,o.binding_id FROM public.aviso_dispatches d JOIN private.aviso_outbox o ON o.dispatch_id=d.id ORDER BY d.channel`)).rows;
  assert.deepEqual(rows.map(r => r.channel), ["push", "sms", "whatsapp"]);
  assert.ok(rows.find(r => r.channel === "push")!.binding_id && !rows.find(r => r.channel === "push")!.consent_id);
  assert.equal(rows.find(r => r.channel === "whatsapp")!.consent_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.equal(rows.find(r => r.channel === "sms")!.consent_id, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  // Revoked consent blocks a NEW paid dispatch.
  await db.exec("UPDATE public.aviso_recipient_consents SET revoked_at=now()");
  await sale(db, { id: "after-revocation", units: 1, seen: 3, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  await db.query("SELECT public.aviso_scan(10)");
  const channels = (await db.query<{ channel: string; n: number }>("SELECT channel,count(*)::int n FROM public.aviso_dispatches GROUP BY channel ORDER BY channel")).rows;
  assert.deepEqual(channels, [{ channel: "push", n: 2 }, { channel: "sms", n: 1 }, { channel: "whatsapp", n: 1 }]);
});

test("an SMS-only rule receives the notice; paid channels wait for the coordinated release switch", async () => {
  const db = await fixture(); await asService(db);
  await activeRule(db, rule, "sms");
  await db.exec(`UPDATE private.aviso_runtime SET paid_enabled=true;
    INSERT INTO public.aviso_recipient_consents VALUES('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','${org}','${user}','sms',NULL,now()-interval '1 day',now()-interval '1 day')`);
  await sale(db, { id: "sms-only", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  // Switch closed: the candidate exists but no paid dispatch or credit reservation is created.
  const closed = (await db.query<{ r: { enqueued: number; skipped: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.deepEqual(closed, { enqueued: 0, skipped: 1 });
  assert.equal((await db.query<{ n: number }>("SELECT count(*)::int n FROM public.intelligent_alerts WHERE alert_code='pdv_item_difference'")).rows[0]!.n, 1);
  assert.equal((await db.query<{ n: number }>("SELECT count(*)::int n FROM public.aviso_dispatches")).rows[0]!.n, 0);
  await db.exec("UPDATE private.aviso_pdv_paid_channels SET enabled=true");
  const open = (await db.query<{ r: { enqueued: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r;
  assert.equal(open.enqueued, 1);
  assert.deepEqual((await db.query<{ channel: string }>("SELECT channel FROM public.aviso_dispatches")).rows, [{ channel: "sms" }]);
});

test("Push is never held by the paid release switch", async () => {
  const db = await fixture(); await asService(db);
  await activeRule(db, rule, "push");
  await sale(db, { id: "push-only", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  assert.equal((await db.query<{ r: { enqueued: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r.enqueued, 1);
});

test("a rule activated after the sale never notifies that sale, even if another older rule exists", async () => {
  const db = await fixture(); await asService(db);
  const insertRule = (ruleId: string, activatedAgo: string) => db.exec(`UPDATE private.aviso_runtime SET delivery_enabled=true;
    INSERT INTO public.aviso_rules(id,organization_id,name,source_kind,alert_code,camera_scope,camera_id,channel,status,created_at,activated_at)
    VALUES('${ruleId}','${org}','Regra','intelligent','pdv_item_difference','all',NULL,'push','active',now()-interval '${activatedAgo}',now()-interval '${activatedAgo}');
    INSERT INTO public.aviso_rule_recipients VALUES('${ruleId}','${org}','${user}',NULL);`);
  await insertRule(rule, "1 hour");                 // old rule
  await sale(db, { id: "before-new-rule", units: 1, seen: 4, ageMinutes: 0.5, analysisAgeMinutes: 0 }); // sale 30s ago, analysis now
  await insertRule(otherRule, "10 seconds");        // activated AFTER the sale, BEFORE analysis and alert
  await db.query("SELECT public.aviso_scan(10)");
  const rules = (await db.query<{ rule_ref_id: string }>("SELECT rule_ref_id FROM public.aviso_dispatches")).rows.map(r => r.rule_ref_id);
  assert.deepEqual(rules, [rule]);
});

test("schema accepts the kind on Push, WhatsApp and SMS and patches the opt-in RPC", async () => {
  const db = await fixture();
  for (const channel of ["push", "whatsapp", "sms"])
    await db.exec(`INSERT INTO public.aviso_rules(organization_id,name,source_kind,alert_code,camera_scope,channel,status)
      VALUES('${org}','${channel}','intelligent','pdv_item_difference','all','${channel}','draft')`);
  await assert.rejects(db.exec(`INSERT INTO public.aviso_rules(organization_id,name,source_kind,alert_code,camera_scope,channel,status)
    VALUES('${org}','op','operational','pdv_item_difference','all','push','draft')`), /aviso_code_kind/);
  await db.exec(`SELECT set_config('test.uid','${user}',false)`);
  for (const channel of ["push", "whatsapp", "sms"]) {
    const created = (await db.query<{ r: { status: string } }>(`SELECT public.aviso_create_and_activate_self('${org}','Diferença no caixa','pdv_item_difference','intelligent',NULL,'all','${channel}',0,0) r`)).rows[0]!.r;
    assert.ok(["active", "draft"].includes(created.status));
  }
  // probable_child keeps its existing SMS prohibition.
  await assert.rejects(db.query(`SELECT public.aviso_create_and_activate_self('${org}','Criança','probable_child','intelligent',NULL,'all','sms',0,0)`), /aviso_rule_invalid/);
  // Rules start as draft: the RPC never activates without the existing authorization path.
  assert.deepEqual((await db.query<{ status: string }>("SELECT DISTINCT status FROM public.aviso_rules")).rows, [{ status: "draft" }]);
});

test("server-environment authorization is fail-closed for generation and delivery of PDV notices only", async () => {
  const db = await fixture(); await asService(db);
  await activeRule(db);
  const materialize = async () => (await db.query<{ n: number }>("SELECT private.aviso_materialize_pdv_item_differences(50) n")).rows[0]!.n;
  // Monitoring disabled in the environment: nothing is generated.
  await authorize(db, false, [{ organizationId: org, branchCode: "37766", terminalId: terminal }]);
  await sale(db, { id: "env-off", units: 1, seen: 4, ageMinutes: -0.5, analysisAgeMinutes: -0.5 });
  assert.equal(await materialize(), 0);
  // Terminal not in the verified list (or another organization's): nothing.
  await authorize(db, true, [{ organizationId: other, branchCode: "37766", terminalId: terminal },
    { organizationId: org, branchCode: "37766", terminalId: "8CFE728B0857" }]);
  assert.equal(await materialize(), 0);
  // Stale snapshot (cron stopped publishing): nothing.
  await authorize(db, true, [{ organizationId: org, branchCode: "37766", terminalId: terminal }]);
  await db.exec("UPDATE private.aviso_pdv_authorization_state SET synced_at=clock_timestamp()-interval '6 minutes'");
  assert.equal(await materialize(), 0);
  // Fresh and authorized: exactly one notice, then enqueued for the opted-in device.
  await authorize(db, true, [{ organizationId: org, branchCode: "37766", terminalId: terminal }]);
  assert.equal(await materialize(), 1);
  assert.equal((await db.query<{ r: { enqueued: number } }>("SELECT public.aviso_scan(10) r")).rows[0]!.r.enqueued, 1);
  const [{ source_id: source, evidence_receipt_id: receipt }] = (await db.query<{ source_id: string; evidence_receipt_id: string }>(
    "SELECT source_id,evidence_receipt_id FROM public.aviso_dispatches")).rows;
  const deliverable = async () => (await db.query<{ ok: boolean }>(
    `SELECT private.aviso_evidence_valid('intelligent','${source}','${org}','${camera}') ok`)).rows[0]!.ok;
  assert.equal(await deliverable(), true);
  // Revoked after enqueue (terminal removed / env disabled / stale): delivery revalidation fails.
  await authorize(db, true, []);
  assert.equal(await deliverable(), false);
  await authorize(db, false, [{ organizationId: org, branchCode: "37766", terminalId: terminal }]);
  assert.equal(await deliverable(), false);
  await authorize(db, true, [{ organizationId: org, branchCode: "37766", terminalId: terminal }]);
  await db.exec("UPDATE private.aviso_pdv_authorization_state SET synced_at=clock_timestamp()-interval '6 minutes'");
  assert.equal(await deliverable(), false);
  // Receipt link: needs current membership (not freshness); disabled => no link.
  await db.exec(`UPDATE public.aviso_dispatches SET status='accepted';
    SELECT set_config('test.uid','${user}',false); SELECT set_config('test.session','${session}',false);`);
  const open = async () => (await db.query<{ r: unknown }>(`SELECT public.aviso_evidence_receipt('${receipt}','${org}') r`)).rows[0]!.r;
  assert.notEqual(await open(), null);
  await authorize(db, false, []);
  await db.exec(`SELECT set_config('test.uid','${user}',false)`);
  assert.equal(await open(), null);
  // Other notice kinds never read the PDV mirror.
  await asService(db);
  const eventId = "99999999-9999-4999-8999-999999999999";
  await db.exec(`INSERT INTO public.events VALUES('${eventId}','${org}','${camera}',NULL,now()+interval '1 day');
    INSERT INTO public.intelligent_alerts(id,organization_id,camera_id,alert_code,severity,dedupe_key,title,summary,confidence,reason,recommendation,evidence_event_ids,source_entity_type,source_entity_id,observed_at)
    VALUES('99999999-9999-4999-8999-99999999aaaa','${org}','${camera}','restricted_access','info','x:1','Acesso','Resumo do acesso',0.9,'motivo','recomendação',ARRAY['${eventId}']::uuid[],'event','${eventId}',now())`);
  assert.equal((await db.query<{ ok: boolean }>(`SELECT private.aviso_evidence_valid('intelligent','99999999-9999-4999-8999-99999999aaaa','${org}','${camera}') ok`)).rows[0]!.ok, true);
  assert.equal((await db.query<{ ok: boolean }>(`SELECT private.aviso_evidence_valid('operational','99999999-9999-4999-8999-99999999aaaa','${org}',NULL) ok`)).rows[0]!.ok, true);
});

test("authorization sync is service-only, validated and atomic", async () => {
  const db = await fixture();
  await db.exec("SELECT set_config('test.role','anon',false)");
  await assert.rejects(db.query("SELECT public.aviso_pdv_sync_authorization(true,'[]'::jsonb)"), /service_role_required/);
  await asService(db);
  for (const bad of ['{"a":1}', '[{"organizationId":"x","branchCode":"37766","terminalId":"FC77706E2048"}]',
    `[{"organizationId":"${org}","branchCode":"0","terminalId":"FC77706E2048"}]`,
    `[{"organizationId":"${org}","branchCode":"37766","terminalId":"fc77706e2048"}]`])
    await assert.rejects(db.query("SELECT public.aviso_pdv_sync_authorization(true,$1::jsonb)", [bad]), /pdv_authorization_invalid/);
  // A rejected sync keeps the previous snapshot unchanged.
  assert.equal((await db.query<{ n: number }>("SELECT count(*)::int n FROM private.aviso_pdv_authorized_terminals")).rows[0]!.n, 1);
  assert.equal((await db.query<{ n: number }>("SELECT public.aviso_pdv_sync_authorization(false,$1::jsonb) n",
    [JSON.stringify([{ organizationId: org, branchCode: "37766", terminalId: terminal }])])).rows[0]!.n, 0);
  assert.equal((await db.query<{ n: number }>("SELECT count(*)::int n FROM private.aviso_pdv_authorized_terminals")).rows[0]!.n, 0);
});

test("migration patches fail closed on drift and never edit history", () => {
  for (const marker of ["pdv_notice_scan_patch_target_mismatch", "pdv_notice_refresh_patch_target_mismatch",
    "pdv_notice_evidence_patch_target_mismatch", "pdv_notice_receipt_patch_target_mismatch",
    "pdv_notice_begin_send_patch_target_mismatch", "pdv_notice_create_codes_patch_target_mismatch"])
    assert.ok(migration.includes(marker), marker);
  // What the migration itself executes (outside dollar-quoted function/DO bodies)
  // never edits customer data.
  const dataGuard = /\b(UPDATE|DELETE FROM)\s+public\.(aviso_rules|aviso_rule_recipients|aviso_recipient_consents|aviso_dispatches|intelligent_alerts)\b/gi;
  const topLevel = migration.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "");
  assert.doesNotMatch(topLevel, dataGuard);
  // Inside function bodies, the ONLY such statement is the send-time block of a
  // closed paid switch in aviso_claim (runtime code, not a migration-time edit).
  const bodies = [...migration.matchAll(dataGuard)].map(m => migration.slice(m.index!, m.index! + 140));
  assert.equal(bodies.length, 1);
  assert.match(bodies[0]!, /^update public\.aviso_dispatches set status='blocked',reason_code='paid_channel_closed'/);
  assert.doesNotMatch(migration, /reserve_assistant_interaction|openai|storage\.objects/i);
  assert.doesNotMatch(migration, /fraude|furto/i);
});

test("multi-installation readers isolate identical fiscal keys and preserve existing grants",async()=>{
 const db=await fixture();
 try{
  await asService(db);
  await db.exec(`
    ALTER TABLE public.pdv_sale_clips
     ADD COLUMN local_module_id uuid, ADD COLUMN agent_id uuid,
     ADD COLUMN analysis_counter_visible_items integer, ADD COLUMN visual_submitted boolean DEFAULT false,
     ADD COLUMN content_sha256 text, ADD COLUMN byte_size integer, ADD COLUMN actual_duration_seconds numeric,
     ADD COLUMN requested_start_at timestamptz DEFAULT now()-interval '1 minute',
     ADD COLUMN requested_end_at timestamptz DEFAULT now(),
     ADD COLUMN attempts integer DEFAULT 0, ADD COLUMN error_code text,
     ADD COLUMN claim_token uuid, ADD COLUMN lease_expires_at timestamptz,
     ADD COLUMN next_attempt_at timestamptz, ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE TABLE public.agents(id uuid,organization_id uuid,site_id uuid,platform text,android_private boolean);
    CREATE TABLE public.agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
    CREATE TABLE public.capture_sessions(agent_id uuid,camera_id uuid,organization_id uuid,started_at timestamptz,ended_at timestamptz);
    CREATE SCHEMA storage;
    CREATE TABLE storage.objects(bucket_id text,name text);
  `);
  await db.exec(read("supabase/migrations/20261128233831_pdv_unified_review_estimate.sql"));
  await db.exec(read("supabase/migrations/20261214194439_pdv_v4_multipart_sale_results.sql"));
  await db.exec(read("supabase/migrations/20261205150705_android_pdv_protect_current_sales_during_retry.sql"));
  const aclQuery=`select p.oid::regprocedure::text signature,p.proacl::text acl,p.prosecdef security_definer
    from pg_proc p where p.proname in ('android_pdv_sale_recovery_policy','aviso_materialize_pdv_item_differences','aviso_pdv_enqueue_block','aviso_pdv_sale_evidence','pdv_receipt_review_estimate','pdv_v4_multipart_candidates') order by 1`;
  const acl=(await db.query(aclQuery)).rows;
  assert.equal(acl.length,6);
  await db.exec(read("supabase/migrations/20261219200206_pdv_module_scoped_sql_readers.sql"));
  assert.deepEqual((await db.query(aclQuery)).rows,acl);
  await activeRule(db);
  const moduleA="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", moduleB="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",agent="cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await sale(db,{id:"same-fiscal",units:1,seen:4,ageMinutes:-0.5,analysisAgeMinutes:-0.5});
  await sale(db,{id:"local-only-source",units:1,seen:8,ageMinutes:-0.5,analysisAgeMinutes:-0.5});
  await db.query("update public.pdv_sale_clips set local_module_id=$1 where sale_id='local-only-source'",[moduleA]);
  // Exact same organization, physical camera, zone, branch, terminal and sale ID.
  // The real installation boundary still has to isolate these rows.
  await db.query(`insert into public.pdv_sale_clips(organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,part_count,status,expires_at,analysis_saved_at,analysis_probable_items,analysis_count_limited,local_module_id)
    select organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,part_count,status,expires_at,analysis_saved_at,9,true,$1
    from public.pdv_sale_clips where sale_id='same-fiscal' and local_module_id is null`,[moduleA]);
  await db.query(`insert into public.pdv_sale_clips(organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,part_count,status,expires_at,analysis_saved_at,analysis_probable_items,analysis_count_limited,local_module_id)
    select organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,2,status,expires_at,analysis_saved_at,20,true,$1
    from public.pdv_sale_clips where sale_id='same-fiscal' and local_module_id is null`,[moduleB]);
  const estimates=await db.query<{local_module_id:string|null;items:number|null}>(`select local_module_id,private.pdv_receipt_review_estimate(id) items from public.pdv_sale_clips where sale_id='same-fiscal' order by local_module_id nulls first`);
  assert.deepEqual(estimates.rows,[{local_module_id:null,items:4},{local_module_id:moduleA,items:9},{local_module_id:moduleB,items:null}]);
  assert.equal((await db.query<{n:number}>("select private.aviso_materialize_pdv_item_differences(50) n")).rows[0]!.n,1);
  const alert=(await db.query<{id:string;source_entity_id:string;condition:{possibleItems:number}}>("select id,source_entity_id,condition from public.intelligent_alerts where alert_code='pdv_item_difference'")).rows[0]!;
  assert.equal(alert.condition.possibleItems,4);
  const evidence=async()=>(await db.query<{d:any}>("select private.aviso_pdv_sale_evidence($1,$2,true) d",[alert.id,org])).rows[0]!.d;
  const block=async()=>(await db.query<{d:string|null}>("select private.aviso_pdv_enqueue_block($1,$2,$3) d",[rule,alert.id,org])).rows[0]!.d;
  assert.equal((await evidence()).saleId,"same-fiscal");assert.equal(await block(),null);
  // Even a pre-existing alert pointing at a local row cannot borrow an official receipt.
  await db.query("update public.intelligent_alerts set source_entity_id=(select id from public.pdv_sale_clips where sale_id='same-fiscal' and local_module_id=$1) where id=$2",[moduleA,alert.id]);
  assert.equal(await evidence(),null);assert.equal(await block(),"source_stale");
  // One complete official multipart remains eligible even when an incomplete local
  // source has the identical sale ID. Official manifests exclude local rows.
  await sale(db,{id:"multipart",units:4,seen:2,parts:2});
  await db.query("update pdv_sale_clips set agent_id=$1,content_sha256=repeat('a',64),byte_size=100000,actual_duration_seconds=60 where sale_id='multipart'",[agent]);
  await db.query(`insert into public.pdv_sale_clips(organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,part_index,part_count,status,expires_at,local_module_id,agent_id)
     select organization_id,branch_code,terminal_id,sale_id,camera_id,zone_id,0,2,'pending',expires_at,$1,$2
     from pdv_sale_clips where sale_id='multipart' and part_index=0`,[moduleA,agent]);
  const candidates=(await db.query<{anchor_id:string}>("select * from public.pdv_v4_multipart_candidates($1,$2,$3,24)",[org,agent,camera])).rows;
  const anchor=(await db.query<{id:string}>("select id from pdv_sale_clips where sale_id='multipart' and part_index=0 and local_module_id is null")).rows[0]!.id;
  assert.deepEqual(candidates,[{anchor_id:anchor}]);
  // Android recovery never retires local evidence even in a deliberately
  // overlapping synthetic scope.
  await db.query("insert into agents values($1,$2,$3,'android',true)",[agent,org,site]);
  await db.query("insert into agent_cameras values($1,$2,true)",[agent,camera]);
  await db.query("insert into capture_sessions values($1,$2,$3,now()-interval '20 minutes',null)",[agent,camera,org]);
  await db.query("update pdv_sale_clips set agent_id=$1, status='pending',requested_end_at=now()-interval '30 minutes',requested_start_at=now()-interval '31 minutes',attempts=2,error_code='video_assembly_failed',content_sha256=null,byte_size=null where sale_id='same-fiscal' and (local_module_id is null or local_module_id=$2)",[agent,moduleA]);
  const result=(await db.query<{d:{retired:number}}>("select public.android_pdv_sale_recovery_policy($1,$2,$3,array[$4]::uuid[]) d",[agent,org,site,camera])).rows[0]!.d;
  assert.equal(result.retired,1);
  const state=(await db.query<{status:string}>("select status from pdv_sale_clips where sale_id='same-fiscal' and local_module_id=$1",[moduleA])).rows[0]!.status;
  assert.equal(state,"pending");
 }finally{await db.close();}
});

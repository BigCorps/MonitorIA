import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Protect grouped settlement preserves tenant isolation, prepaid time and delivery idempotency", async (t) => {
  const db = new PGlite();
  const org = "10000000-0000-4000-8000-000000000001";
  const other = "10000000-0000-4000-8000-000000000002";
  const owner = "20000000-0000-4000-8000-000000000001";
  const viewer = "20000000-0000-4000-8000-000000000002";
  const monthly = "30000000-0000-4000-8000-000000000001";
  const annual = "30000000-0000-4000-8000-000000000002";
  const foreign = "30000000-0000-4000-8000-000000000003";

  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create schema private;
      grant usage on schema private to authenticated;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, created_at timestamptz not null default now(),
        raw_user_meta_data jsonb not null default '{}');
      create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz,aal text);
      create function auth.uid() returns uuid language sql as $$select current_setting('test.actor',true)::uuid$$;
      grant usage on schema auth to authenticated;
      create function private.require_monitoria_service_role() returns void language plpgsql as $$
        begin if current_setting('role') <> 'service_role' then raise exception 'unauthorized'; end if; end$$;
      create function private.aviso_expected_push_origin(uuid) returns text language sql as $$select 'https://monitoria.cam'::text$$;
      create function private.user_effective_mfa_required(uuid) returns boolean language sql as $$select false$$;
      create table public.aviso_recipient_consents(organization_id uuid,user_id uuid,channel text,phone_e164 text,
        phone_verified_at timestamptz,consented_at timestamptz,revoked_at timestamptz);
      create table private.aviso_push_devices(origin text,device_id uuid,generation int,organization_id uuid,user_id uuid,app_id uuid,
        external_alias text,session_id uuid,revoked_at timestamptz,expires_at timestamptz);
      create table public.aviso_push_bindings(origin text,device_id uuid,generation int,organization_id uuid,user_id uuid,app_id uuid,
        external_alias text,subscription_id uuid,revoked_at timestamptz,expires_at timestamptz);
      create table public.addon_catalog(code text primary key,amount_cents int,configuration jsonb,is_active boolean,currency text);
      grant select,insert on public.aviso_recipient_consents,public.addon_catalog to service_role;
      create type public.organization_role as enum ('owner','admin','viewer');
      create table public.organizations(id uuid primary key, name text not null default 'Organização',
        slug text unique, created_by uuid references auth.users(id));
      create table public.organization_members(organization_id uuid, user_id uuid, role public.organization_role, primary key(organization_id,user_id));
      create function private.fixture_create_owner() returns trigger language plpgsql security definer as $$
        begin if new.created_by is not null then
          insert into public.organization_members values (new.id, new.created_by, 'owner');
        end if; return new; end $$;
      create trigger fixture_create_owner after insert on public.organizations for each row execute function private.fixture_create_owner();
      create table public.sites(id uuid primary key default gen_random_uuid(), organization_id uuid, name text default 'Loja de teste',
        timezone text default 'America/Sao_Paulo', created_at timestamptz default now());
      create table public.camera_entitlements(organization_id uuid,assistant_access_allowed boolean,metadata_retention_days int,camera_id uuid,
        access_source text,period_starts_at timestamptz,capture_ends_at timestamptz,trial_run_id uuid);
      create table public.cameras(id uuid primary key default gen_random_uuid(), organization_id uuid);
      create table public.vip_projects(id uuid primary key default gen_random_uuid(), organization_id uuid, status text);
      create table public.trial_runs(id uuid primary key,organization_id uuid,capture_started_at timestamptz,capture_ends_at timestamptz,exploration_ends_at timestamptz);
      create table public.camera_health_observations(organization_id uuid,camera_id uuid,captured_at timestamptz);
      create table public.pdv_legal_sync_checkpoints(organization_id uuid,branch_code text,status text,last_successful_at timestamptz);
      create table public.pdv_legal_sync_batches(organization_id uuid,branch_code text,state text,window_from timestamptz,window_to timestamptz);
      create table private.aviso_runtime(singleton boolean,delivery_enabled boolean);
      insert into private.aviso_runtime values(true,true);
      grant usage on schema private,auth to service_role;
      create function private.is_org_member(target uuid) returns boolean language sql security definer as
        $$select exists(select from public.organization_members where organization_id = target and user_id = current_setting('test.actor')::uuid)$$;
      create function private.has_org_role(target uuid, roles public.organization_role[]) returns boolean language sql security definer as
        $$select exists(select from public.organization_members where organization_id = target and user_id = current_setting('test.actor')::uuid and role = any(roles))$$;
      create function public.current_session_meets_mfa_policy() returns boolean language sql stable as
        $$select current_setting('test.aal', true) = 'aal2'$$;
      grant select on public.organization_members, public.sites to service_role;
      grant select,insert on public.organizations to service_role;
      grant insert on public.sites to service_role;
      grant update on public.sites to service_role;
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261127184939_protect_commercial_foundation.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127190433_protect_commercial_mfa.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127190946_protect_pix_checkout.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127214809_protect_commercial_pairing.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127220405_protect_commercial_inventory.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127222521_protect_commercial_alerts.sql", import.meta.url), "utf8"));
    for (const migration of ["20261127021400_daily_report_state.sql","20261127021403_daily_report_worker.sql","20261127224136_protect_health_daily_reports.sql","20261128030425_protect_pix_reconciliation.sql","20261128034500_protect_workspace_onboarding.sql","20261128124153_protect_commercial_worker_targets.sql","20261128130000_protect_release_workspace.sql","20261128131407_protect_release_pix_kill_switch.sql","20261128135347_protect_onboarding_intent.sql","20261128193013_protect_site_demo.sql","20261130163929_protect_demo_sessions.sql","20261130173734_protect_demo_duration.sql","20261130190203_protect_pix_public_scope.sql","20261130190505_protect_pix_order_equipment.sql","20261201150444_protect_commercial_notification_tests.sql","20261201163559_protect_whatsapp_gateway_permit.sql"]) {
      await db.exec(await readFile(new URL("../supabase/migrations/" + migration, import.meta.url), "utf8"));
    }
    await db.query("insert into public.organizations(id) values ($1), ($2)", [org, other]);
    await db.query("insert into auth.users values ($1), ($2)", [owner, viewer]);
    await db.query("insert into public.organization_members values ($1,$2,'owner'), ($3,$4,'viewer')", [org, owner, other, viewer]);
    await db.query("insert into public.sites (id,organization_id) values ($1,$4), ($2,$4), ($3,$5)", [monthly, annual, foreign, org, other]);
    await db.exec("set role service_role");

    await t.test("preview allows one demonstration for a registered device at an unpaid site", async () => {
      const installation = randomUUID(), device = randomUUID(), hash = "d".repeat(64);
      await db.exec("begin");
      try {
        await db.query("insert into public.protect_installations(id,organization_id,site_id,token_hash) values($1,$2,$3,$4)",
          [installation, org, monthly, hash]);
        const begin = async (key: string, id: string) => (await db.query<{result: string}>(
          "select public.protect_begin_site_demo($1,$2) as result", [key,id])).rows[0].result;
        assert.equal(await begin("e".repeat(64), device), "unauthorized");
        assert.equal(await begin(hash, device), "device_pending");
        await db.query(`insert into public.protect_devices(installation_id,organization_id,site_id,device_id,name,operator,state)
          values($1,$2,$3,$4,'Demo','','unknown')`, [installation,org,monthly,device]);
        assert.deepEqual(await Promise.all([begin(hash, device), begin(hash, device)]), ["started", "demo_used"]);
        await db.query("update public.protect_installations set revoked_at=now() where id=$1",[installation]);
        assert.equal(await begin(hash, device), "unauthorized");
        await db.exec("set local role authenticated");
        await assert.rejects(() => begin(hash,device), /permission denied/);
      } finally { await db.exec("rollback"); }
    });

    await t.test("public Pix scope defaults off and remains readable only by the service role", async () => {
      const settings = () => db.query<{ value: { general_enabled: boolean } | null }>(
        "select public.protect_release_pix_settings() as value");
      await db.exec("begin");
      try {
        const scope = (await settings()).rows[0].value;
        assert.equal(scope?.general_enabled ?? false, false);
        await db.exec("set local role authenticated");
        await assert.rejects(settings, /permission denied/);
      } finally { await db.exec("rollback"); }
    });

    await t.test("initial checkout requires an enrolled device on a live installation", async () => {
      await db.exec("begin");
      try {
        const authorizedOrder = (await db.query<{ id: string }>("select public.protect_create_order($1,$2,$3,$4) as id",
          [owner, org, randomUUID(), JSON.stringify([{ site_id: monthly, plan: "monthly" }])])).rows[0].id;
        const ready = async (organization = org) => (await db.query<{ ready: boolean }>(
          "select public.protect_pix_order_equipment_ready($1,$2) as ready", [organization, authorizedOrder])).rows[0].ready;
        assert.equal(await ready(), false);
        const installation = randomUUID();
        await db.query("insert into public.protect_installations(id,organization_id,site_id,token_hash) values($1,$2,$3,$4)",
          [installation, org, monthly, "a".repeat(64)]);
        await db.query("insert into public.protect_devices(installation_id,organization_id,site_id,device_id,name,operator,state) values($1,$2,$3,$4,'Caixa','','unknown')",
          [installation, org, monthly, randomUUID()]);
        assert.equal(await ready(), true);
        assert.equal(await ready(randomUUID()), false);
        await db.query("update public.protect_installations set revoked_at=now() where id=$1",[installation]);
        assert.equal(await ready(), false);
        await db.exec("set local role authenticated");
        await assert.rejects(ready, /permission denied/);
      } finally { await db.exec("rollback"); }
    });

    await t.test("demo sessions permit retries after interruption without resetting enrollment or granting continuous access", async () => {
      const installation = randomUUID(), first = randomUUID(), second = randomUUID(), token = "e".repeat(64);
      await db.exec("begin");
      try {
        await db.query("insert into public.protect_installations(id,organization_id,site_id,token_hash) values($1,$2,$3,$4)",
          [installation, org, monthly, token]);
        await db.query(`insert into public.protect_devices(installation_id,organization_id,site_id,device_id,name,operator,state)
           values($1,$2,$3,$4,'Balcão','','unknown'),($1,$2,$3,$5,'Caixa','','unknown')`, [installation,org,monthly,first,second]);
        await db.query("select public.protect_begin_site_demo($1,$2)", [token, first]);
        const manage = async (action: string, device: string | null, session: string | null, completed = false, hash = token) =>
          (await db.query<{ response: { result: string; session_id?: string; duration_seconds?: number } }>(
            "select public.protect_manage_demo_session($1,$2,$3,$4,$5) as response", [hash, action, device, session ?? randomUUID(), completed])).rows[0].response;
        assert.equal((await manage("start", first, null, false, "f".repeat(64))).result, "unauthorized");
        assert.equal((await manage("start", randomUUID(), null)).result, "device_pending");
        const one = await manage("start", first, null);
        assert.equal(one.result, "started");
        assert.equal(one.duration_seconds, 600);
        const replay = await manage("start", first, one.session_id!);
        assert.equal(replay.session_id, one.session_id);
        assert.equal((await manage("start", second, null)).result, "demo_busy");
        assert.equal((await manage("finish", null, one.session_id!)).result, "ended");
        assert.equal((await manage("start", second, null)).result, "demo_busy");
        await db.query("update public.protect_demo_sessions set expires_at=clock_timestamp()-interval '1 second' where site_id=$1", [monthly]);
        assert.equal((await manage("finish", null, one.session_id!)).result, "ended");
        const two = await manage("start", second, null);
        assert.equal(two.result, "started");
        assert.notEqual(two.session_id, one.session_id);
        assert.equal((await manage("finish", null, one.session_id!, true)).result, "demo_unknown");
        assert.equal((await manage("start", first, null)).result, "demo_busy");
        await db.query("update public.protect_demo_sessions set expires_at=clock_timestamp()-interval '1 second' where site_id=$1", [monthly]);
        assert.equal((await manage("finish", null, two.session_id!, true)).result, "demo_expired");
        assert.equal((await manage("finish", null, two.session_id!)).result, "ended");
        const three = await manage("start", first, null);
        assert.equal(three.result, "started");
        assert.equal((await manage("finish", null, three.session_id!, true)).result, "ended");
        assert.equal((await manage("start", first, null)).result, "demo_used");
        await db.query("update public.protect_demo_sessions set completed=false, attempts=3, expires_at=now()-interval '1 second' where site_id=$1", [monthly]);
        assert.equal((await manage("start", first, null)).result, "demo_used");
        assert.equal((await db.query<{ count: number }>("select count(*)::int as count from public.protect_devices where site_id=$1", [monthly])).rows[0].count, 2);
        assert.equal((await db.query<{ count: number }>("select count(*)::int as count from public.protect_subscriptions where site_id=$1", [monthly])).rows[0].count, 0);
        await db.exec("set local role authenticated");
        await assert.rejects(() => manage("start", first, null), /permission denied/);
      } finally { await db.exec("rollback"); }
    });

    await t.test("Protect intent survives a new authenticated session and preserves camera paths", async () => {
      const invited = randomUUID(), nonce = randomUUID(), cameraSignup = randomUUID();
      const email = "journey@example.test";
      await db.query("select public.protect_reserve_signup($1,$2)", [email,nonce]);
      await db.exec("reset role");
      await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)", [invited,email,{protect_signup_nonce:nonce}]);
      await db.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'camera@example.test',now())",[cameraSignup]);
      await db.exec("set role service_role");
      await db.query("select public.protect_reserve_signup('camera@example.test',$1)", [nonce]);
      await db.exec("reset role");
      await db.query("update auth.users set raw_user_meta_data=$1 where id=$2",[{protect_signup_nonce:nonce},cameraSignup]);
      const actor = async (user: string) => {
        await db.exec("reset role; set role authenticated");
        await db.query("select set_config('test.actor',$1,false),set_config('test.aal','aal2',false)",[user]);
        return (await db.query<{entry: string | null}>("select public.protect_entry_context() as entry")).rows[0].entry;
      };
      assert.equal(await actor(invited), null);
      await assert.rejects(() => db.query("select public.protect_reserve_signup($1,$2)", [email,nonce]), /permission denied/);
      assert.equal(await actor(cameraSignup), null);
      await db.exec("reset role");
      await db.query("update auth.users set email_confirmed_at=now() where id=$1", [invited]);
      assert.equal(await actor(invited), "setup");
      assert.equal(await actor(owner), null);
      await db.exec("reset role");
      await db.query("insert into public.vip_projects(organization_id,status) values($1,'active')", [other]);
      assert.equal(await actor(viewer), null);
      await db.exec("reset role; set role service_role");
      await db.query("select public.protect_begin_workspace($1, 'Local Protect', null)", [invited]);
      const workspace = (await db.query<{organization_id: string}>("select organization_id from public.organization_members where user_id=$1", [invited])).rows[0].organization_id;
      assert.equal(await actor(invited), "central");
      await db.exec("reset role");
      await db.query("insert into public.cameras(organization_id) values($1)", [workspace]);
      assert.equal(await actor(invited), null);
      await db.exec("reset role");
      await db.query("delete from public.cameras where organization_id=$1",[workspace]);
      assert.equal(await actor(invited), "central");
      assert.equal((await db.query<{started: boolean}>("select public.protect_start_camera_setup($1) as started", [other])).rows[0].started, false);
      assert.equal((await db.query<{started: boolean}>("select public.protect_start_camera_setup($1) as started", [workspace])).rows[0].started, true);
      assert.equal(await actor(invited), null);
      await db.exec("reset role; set role service_role");
      assert.equal((await db.query<{sites: number}>("select count(*)::int as sites from public.sites where organization_id=$1",[workspace])).rows[0].sites, 1);
    });

    await t.test("the production canary grants the reserved workspace only to the verified invitee", async () => {
      const invited = randomUUID();
      const reserved = randomUUID();
      const email = "pilot@example.test";
      await db.exec("reset role");
      await db.query("insert into auth.users(id,email) values ($1,$2)", [invited,email]);
      await db.query(`insert into private.protect_release_workspace(organization_id,email_sha256,admission_until)
        values ($1,encode(sha256(convert_to($2,'UTF8')),'hex'),now()+interval '1 day')`, [reserved,email]);
      await db.exec("set role service_role");
      const prepare = async (actor: string, expected = reserved) => (await db.query<{ prepared: boolean }>(
        "select public.protect_prepare_release_workspace($1, 'Local de homologação', $2) as prepared", [actor,expected],
      )).rows[0].prepared;
      assert.deepEqual((await db.query<{ scope: unknown }>("select public.protect_release_pix_settings() as scope")).rows[0].scope,
        { organization_id: reserved, enabled: false, credits_enabled: false, general_enabled: false });
      await assert.rejects(() => prepare(invited), /protect_release_workspace_unavailable/);
      await assert.rejects(() => prepare(owner), /protect_release_workspace_unavailable/);
      await db.exec("reset role");
      await db.query("update auth.users set email_confirmed_at=now() where id=$1", [invited]);
      await db.exec("set role service_role");
      await assert.rejects(() => prepare(invited, randomUUID()), /protect_release_workspace_unavailable/);
      assert.deepEqual(await Promise.all([prepare(invited),prepare(invited)]), [true,false]);
      assert.deepEqual((await db.query("select organization_id from public.organization_members where user_id=$1", [invited])).rows,
        [{ organization_id: reserved }]);
      await db.exec("reset role; set role authenticated");
      try {
        await assert.rejects(() => db.query("select public.protect_release_pix_settings()"), /permission denied/);
      } finally { await db.exec("reset role"); }
      await db.exec("delete from private.protect_release_workspace; set role service_role");
    });

    await t.test("commercial schedulers find pending work across tenants without granting actors access", async () => {
      await db.exec("begin");
      try {
        const firstOrder = randomUUID(), secondOrder = randomUUID();
        await db.query("insert into public.protect_orders(id, organization_id, request_id, amount_cents) values ($1,$2,$3,4990),($4,$5,$6,4990)",
          [firstOrder, org, randomUUID(), secondOrder, other, randomUUID()]);
        await db.query(`insert into public.protect_pix_charges(order_id,status,expires_at,created_at) values
          ($1,'preparing',now()+interval '10 minutes',now()-interval '2 minutes'),
          ($2,'preparing',now()+interval '10 minutes',now()-interval '3 minutes')`, [firstOrder, secondOrder]);
        assert.deepEqual((await db.query("select * from public.protect_pix_work_organizations()")).rows,
          [{ organization_id: other }, { organization_id: org }]);
        await db.query("select public.protect_flag_unconfirmed_pix($1)", [other]);
        assert.deepEqual((await db.query("select * from public.protect_pix_work_organizations()")).rows, [{ organization_id: org }]);
        await db.query(`update public.protect_pix_charges set status='pending', txid=$1, copy_code='fixture',
          expires_at=now()-interval '4 days', next_check_at=now()-interval '5 days' where order_id=$2`, ["w".repeat(31), secondOrder]);
        assert.deepEqual((await db.query("select * from public.protect_pix_work_organizations()")).rows, [{ organization_id: org }]);
      } finally { await db.exec("rollback"); }
      await db.exec("reset role; set role authenticated");
      try {
        for (const sql of ["protect_pix_work_organizations()", "protect_alert_work_organizations(array['push'])",
          "protect_report_work_organizations()", "protect_report_work_recipients()", "protect_prune_report_work()"]) {
          await assert.rejects(() => db.query("select * from public." + sql), /permission denied/);
        }
      } finally { await db.exec("reset role; set role service_role"); }
    });

    await t.test("creates one Protect workspace and does not change existing Standard or VIP memberships", async () => {
      const newUser = "20000000-0000-4000-8000-000000000003";
      const prepare = async (actor: string, site: string) => (await db.query<{ created: boolean }>(
        "select public.protect_prepare_workspace($1, $2) as created", [actor, site],
      )).rows[0].created;
      await db.exec("reset role");
      await db.query("insert into auth.users values ($1)", [newUser]);
      await db.exec("set role service_role");
      await assert.rejects(() => prepare(newUser, ""), /protect_invalid_workspace/);
      assert.equal(await prepare(owner, "não cria"), false);
      assert.equal(await prepare(viewer, "não cria"), false);
      assert.deepEqual(await Promise.all([prepare(newUser, "Posto Central"), prepare(newUser, "Outro local")]), [true, false]);
      assert.deepEqual((await db.query("select s.name from public.sites s join public.organization_members m on m.organization_id=s.organization_id where m.user_id=$1", [newUser])).rows,
        [{ name: "Posto Central" }]);
      await db.exec("reset role; set role authenticated");
      try { await assert.rejects(() => prepare(newUser, "Outro local"), /permission denied/); }
      finally { await db.exec("reset role; set role service_role"); }
    });

    const order = async (sites: object[], actor = owner, request = randomUUID()) => {
      const { rows } = await db.query<{ id: string }>("select public.protect_create_order($1,$2,$3,$4) as id",
        [actor, org, request, JSON.stringify(sites)]);
      return rows[0].id;
    };
    const selection = [{ site_id: monthly, plan: "monthly", amount_cents: 1 }, { site_id: annual, plan: "annual" }];
    await assert.rejects(() => order([{ site_id: foreign, plan: "monthly" }]), /protect_invalid_order/);
    await assert.rejects(() => order([selection[0], selection[0]]), /protect_invalid_order/);
    await assert.rejects(() => order(selection, viewer), /protect_order_forbidden/);
    const request = randomUUID();
    const id = await order(selection, owner, request);
    assert.equal(await order(selection.toReversed(), owner, request), id);
    await assert.rejects(() => order([selection[0]], owner, request), /protect_order_request_mismatch/);
    await db.query("update public.protect_orders set created_at = '2026-01-30' where id = $1", [id]);
    const claim = async (organization: string, actor: string) => {
      const { rows } = await db.query<{ claimed: boolean }>("select public.protect_claim_pix_charge($1,$2,$3) as claimed",
        [id, organization, actor]);
      return rows[0].claimed;
    };
    await assert.rejects(() => claim(other, viewer), /protect_order_forbidden/);
    assert.equal(await claim(org, owner), true);
    assert.equal(await claim(org, owner), false);
    const activate = async (paymentOrder: string, reference: string, amount: number, paidAt: string) => {
      const { rows } = await db.query<{ applied: boolean }>(
        "select public.protect_apply_confirmed_payment($1,'pix',$2,$3,$4) as applied", [paymentOrder, reference, amount, paidAt],
      );
      return rows[0].applied;
    };
    await assert.rejects(() => activate(id, "payment-1", 1, "2026-01-31T15:00:00Z"), /protect_payment_mismatch/);
    assert.equal(await activate(id, "payment-1", 54980, "2026-01-31T15:00:00Z"), true);
    assert.equal(await activate(id, "payment-1", 54980, "2026-01-31T15:00:00Z"), false);
    const second = await order([{ site_id: monthly, plan: "monthly" }]);
    await db.query("update public.protect_orders set created_at = '2026-02-01T14:00:00Z' where id = $1", [second]);
    await assert.rejects(() => activate(second, "payment-1", 4990, "2026-02-01T15:00:00Z"), /duplicate key/);
    assert.equal(await activate(second, "payment-2", 4990, "2026-02-01T15:00:00Z"), true);

    const active = await db.query<{ site_id: string; paid_until: Date }>("select site_id, paid_until from public.protect_subscriptions order by site_id");
    assert.deepEqual(active.rows.map(r => [r.site_id, r.paid_until.toISOString()]), [
      [monthly, "2026-03-28T15:00:00.000Z"], [annual, "2027-01-31T15:00:00.000Z"],
    ]);

    await t.test("pairing codes are isolated, single use and revocable", async (t) => {
      const code = "a".repeat(64);
      const replaced = "b".repeat(64);
      const token = "c".repeat(64);
      const issue = (site: string, actor: string, hash: string) =>
        db.query("select public.protect_issue_pairing_code($1,$2,$3,$4)", [org, site, actor, hash]);
      const exchange = async (hash: string, expectedSite?: string) => (await db.query<{ id: string | null }>(
        "select public.protect_exchange_pairing_code($1,$2,$3) as id", [hash, token, expectedSite ?? null],
      )).rows[0].id;
      const config = async () => (await db.query<{
        site_id: string; site_name: string; mode: string; monitoring_until: Date | null; checked_at: Date;
      }>("select * from public.protect_installation_config($1)", [token])).rows[0];

      await assert.rejects(() => issue(foreign, owner, code), /protect_pairing_forbidden/);
      await assert.rejects(() => issue(monthly, viewer, code), /protect_pairing_forbidden/);
      await issue(monthly, owner, replaced);
      await issue(monthly, owner, code);
      assert.equal(await exchange(replaced), null);
      assert.equal(await exchange(code, annual), null);
      assert.ok(await exchange(code, monthly));
      assert.equal(await exchange(code), null);
      await assert.rejects(() => issue(monthly, owner, replaced), /protect_installation_already_linked/);
      await t.test("Windows sync fences tenants, retries, subscriptions and remote operations", async (t) => {
        const id = randomUUID();
        const device = { id, name: "Caixa", operator: "", state: "connected", last_detection: Math.floor(Date.now() / 1000), paused_until: 0, revision: 0 };
        type Reply = { mode: string; last_sequence: number; commands: { name: string | null; paused_until: number | null; revision: number; removed: boolean }[] };
        const sync = async (seq: number, site = monthly, devices: object[] = [device], network = "confirmed", captured = Math.floor(Date.now() / 1000), complete = true, removed: string[] = []) =>
          (await db.query<{ reply: Reply | null }>("select public.protect_sync_inventory($1,$2,$3,$4,$5,$6,$7,$8) as reply",
            [token, site, seq, captured, network, complete, JSON.stringify(devices), JSON.stringify(removed)])).rows[0].reply;
        const edit = async (actor: string, site: string, name: string | null, pause: number | null) =>
          (await db.query<{ ok: boolean }>("select public.protect_edit_device($1,$2,$3,$4,$5,$6) as ok",
            [org, site, id, actor, name, pause])).rows[0].ok;
        const current = async () => (await db.query<{ name: string; state: string; paused_until: number; removed_at: Date | null }>(
          "select name,state,paused_until,removed_at from public.protect_devices where device_id = $1", [id])).rows[0];

        assert.equal(await sync(1, foreign), null);
        assert.equal(await current(), undefined);
        assert.equal((await sync(1))?.mode, "setup");
        assert.equal((await current()).state, "unknown");
        assert.equal(await edit(viewer, monthly, "Invasor", null), false);
        assert.equal(await edit(owner, annual, "Outro estabelecimento", null), false);
        assert.equal(await edit(owner, monthly, "Balcão", null), true);
        assert.equal(await edit(owner, monthly, null, 60), true);
        const queued = (await sync(2))!.commands[0];
        assert.equal(queued.name, "Balcão");
        assert.equal(queued.revision, 2);
        assert.ok(queued.paused_until);
        assert.equal((await current()).name, "Caixa");
        const updated = { ...device, ...queued, state: "paused" };
        assert.deepEqual((await sync(3, monthly, [updated]))?.commands, []);
        assert.equal((await current()).name, "Balcão");
        assert.equal((await current()).state, "paused");
        assert.equal((await sync(2, monthly, []))?.last_sequence, 3);
        assert.equal((await current()).removed_at, null);

        assert.equal(await edit(owner, monthly, null, 0), true);
        const audit = await db.query<{ actor_id: string }>("select actor_id from public.protect_device_edits order by revision");
        assert.deepEqual(audit.rows.map(entry => entry.actor_id), [owner, owner, owner]);
        const resume = (await sync(4, monthly, [updated]))!.commands[0];
        assert.equal(resume.paused_until, 0);
        assert.equal(resume.name, null);
        await db.query("update public.protect_subscriptions set paid_until = now() + interval '10 minutes' where site_id = $1", [monthly]);
        const resumed = { ...updated, revision: resume.revision, paused_until: 0, state: "connected" };
        assert.equal((await sync(5, monthly, [resumed]))?.mode, "monitoring");
        assert.equal((await current()).state, "connected");
        await t.test("protect notifications deduplicate and spend site credits only after authorization", async () => {
          await db.query("insert into public.aviso_recipient_consents values ($1,$2,'sms','5511999999999',now(),now(),null), ($1,$2,'whatsapp','5511999999999',now(),now(),null)", [org, owner]);
          const preference = (site: string, channel: string) => db.query<{ saved: boolean }>("select public.protect_save_notification($1,$2,$3,$4,true) as saved", [org, site, owner, channel]);
          assert.equal((await preference(foreign, "sms")).rows[0].saved, false);
          assert.equal((await preference(monthly, "sms")).rows[0].saved, true);
          assert.equal((await preference(monthly, "whatsapp")).rows[0].saved, true);
          const queue = (site: string, channel: string) => db.query<{ result: string }>("select public.protect_queue_test($1,$2,$3,$4) as result",[org,site,owner,channel]);
          assert.equal((await queue(foreign, "sms")).rows[0].result, "unavailable");
          assert.equal((await queue(monthly, "sms")).rows[0].result, "queued");
          assert.equal((await queue(monthly, "sms")).rows[0].result, "rate_limited");
          assert.equal((await queue(monthly, "whatsapp")).rows[0].result, "queued");
          assert.deepEqual((await db.query("select * from public.protect_alert_work_organizations(array['sms','whatsapp'])")).rows, [{ organization_id: org }]);
          type Claim = { id?: string; skipped?: boolean; kind?: string; phone?: string };
          const claim = async (organization: string, channel: string) => (await db.query<{ result: Claim | null }>(
            "select public.protect_claim_notification($1,ARRAY[$2]) as result", [organization, channel])).rows[0].result;
          assert.equal(await claim(other,"sms"), null);
          const testClaim = await claim(org,"sms");
          assert.equal(testClaim?.kind,"test");
          assert.equal(testClaim?.phone,"5511999999999");
          const testWhatsApp = await claim(org,"whatsapp");
          assert.equal(testWhatsApp?.kind,"test");
          await db.query("update public.protect_deliveries set state = 'accepted' where id = $1", [testWhatsApp?.id]);
          const credits = async (site = monthly) => (await db.query<{ balance: number }>(
            "select public.protect_alert_balance($1,$2,$3) as balance", [org,site,owner])).rows[0].balance;
          assert.equal(await credits(),90);
          await db.query("update public.protect_deliveries set state = 'accepted', created_at = now() - interval '2 minutes' where id = $1", [testClaim?.id]);
          // Commercial tests have no 24-hour lock; only a short duplicate guard.
          assert.equal((await queue(monthly, "sms")).rows[0].result, "queued");
          const repeatedTest = await claim(org, "sms");
          assert.equal(repeatedTest?.kind, "test");
          await db.query("update public.protect_deliveries set state = 'accepted' where id = $1", [repeatedTest?.id]);
          assert.equal(await credits(), 90);

          const order = async () => (await db.query<{ id: string | null }>("select public.protect_buy_credits($1,$2,$3,$4,'assistant_pack_100') as id",
            [org,monthly,owner,purchaseRequest])).rows[0].id;
          const purchaseRequest = randomUUID();
          await db.query("insert into public.addon_catalog values ('assistant_pack_100',1990,$1,true,'BRL')",
            [JSON.stringify({kind:"assistant_credit_pack",interactions:100,validityDays:365})]);
          const purchase = await order();
          assert.ok(purchase);
          assert.equal(await order(),purchase);
          const startPix = async (tenant = org, actor = owner) => (await db.query<{ claimed: boolean }>(
            "select public.protect_claim_pix_charge($1,$2,$3) as claimed",[purchase,tenant,actor])).rows[0].claimed;
          await assert.rejects(() => startPix(other,viewer),/protect_order_forbidden/);
          assert.equal(await startPix(),true);
          assert.equal(await startPix(),false);
          assert.equal(await credits(),90);
          const settle = (cost: number) => db.query<{ applied: boolean }>("select public.protect_apply_credit_payment($1,'pix','credit-bank-ref',$2,now()) as applied", [purchase,cost]);
          await assert.rejects(() => settle(100),/protect_payment_mismatch/);
          assert.equal((await settle(1990)).rows[0].applied,true);
          assert.equal((await settle(1990)).rows[0].applied,false);
          assert.equal(await credits(),190);
          assert.equal(await credits(annual),90);

          const event = { id: randomUUID(), device: id, kind:"absent", at:Math.floor(Date.now()/1000)+1 };
          const report = async (reportId: string) => db.query("select public.protect_sync_with_events($1,$2,5,$3,'confirmed',true,$4,'[]',$5)",
            [token,monthly,event.at,JSON.stringify([{...resumed,state:"absent"}]),JSON.stringify([{...event,id:reportId}])]);
          await report(event.id);
          await report(randomUUID());
          assert.equal((await db.query("select id from public.protect_occurrences")).rows.length,1);
          // A repeated sequence cannot change the state used to authorize a delivery.
          assert.equal(await (await claim(org,"sms"))?.skipped,true);
          await db.query("update public.protect_devices set state='absent' where device_id=$1",[id]);
          await db.query("insert into public.protect_deliveries(organization_id,site_id,recipient_id,channel,state,credit_period,valid_until) select $1,$2,$3,'sms','accepted',date_trunc('month',now() at time zone 'America/Sao_Paulo')::date,now() from generate_series(1,90)",[org,monthly,owner]);
          const paid = await claim(org,"whatsapp");
          assert.equal(paid?.kind,"absent");
          assert.equal(await credits(),99);
          const settleDelivery = async (state: string, proof: string | null) => (await db.query<{ result: boolean }>(
            "select public.protect_settle_notification($1,$2,$3,null,$4) as result", [org, paid?.id, state, proof])).rows[0].result;
          assert.equal(await settleDelivery("accepted",null),false);
          assert.equal(await settleDelivery("unknown",null),true);
          assert.equal(await credits(),99);
          assert.equal(await settleDelivery("rejected",null),false);
          assert.equal(await settleDelivery("rejected","fixture-gateway-confirmed-rejection"),true);
          assert.equal(await credits(),100);
          await db.query("update public.protect_devices set state='connected' where device_id=$1",[id]);
        });
        await t.test("health opens one incident, suppresses individual delivery and creates a camera-free daily report", async () => {
          const site = annual;
          const siteCode = "f".repeat(64);
          const siteToken = "e".repeat(64);
          const terminal = randomUUID();
          const scalar = async <T,>(query: string, args: unknown[] = []) => (await db.query<{ value: T }>(query,args)).rows[0].value;
          await issue(site, owner, siteCode);
          const linked = await scalar<string>("select public.protect_exchange_pairing_code($1,$2,$3) as value",[siteCode,siteToken,site]);
          await db.query("select public.protect_save_notification($1,$2,$3,'sms',true)",[org,site,owner]);
          const item = {...device,id:terminal};
          const updated = async (sequence: number, network: string, state = "connected", events: object[] = []) =>
            db.query("select public.protect_sync_with_events($1,$2,$3,extract(epoch from now())::bigint,$4,true,$5,'[]',$6)",
              [siteToken,site,sequence,network,JSON.stringify([{...item,state}]),JSON.stringify(events)]);
          const statuses = async () => (await db.query<{cause: string; recovery_samples: number; closure: string | null}>(
            "select cause,recovery_samples,closure from public.protect_health_incidents where site_id=$1 order by started_at",[site])).rows;
          await updated(1,"confirmed");
          await updated(2,"interrupted","unknown");
          await updated(3,"interrupted","unknown");
          assert.deepEqual(await statuses(),[{cause:"network",recovery_samples:0,closure:null}]);
          type HealthDelivery={id:string;kind:string;incident:string;skipped?:boolean};
          const claim = async () => scalar<HealthDelivery | null>("select public.protect_claim_notification($1,ARRAY['sms']) as value",[org]);
          const first = await claim();
          assert.equal(first?.kind,"network_interrupted");
          await db.query("select public.protect_settle_notification($1,$2,'accepted','fixture-health-message')",[org,first?.id]);
          const absent = {id:randomUUID(),device:terminal,kind:"absent",at:Math.floor(Date.now()/1000)+1};
          await updated(4,"confirmed","absent",[absent]);
          await updated(4,"confirmed","absent",[absent]);
          assert.equal((await statuses())[0].recovery_samples,1);
          assert.equal((await claim())?.skipped,true);
          await updated(5,"confirmed","connected");
          assert.equal((await statuses())[0].closure,"restored");
          const returned = await claim();
          assert.equal(returned?.kind,"restored");
          assert.equal(returned?.incident,first?.incident);

          await db.query("update public.protect_installation_health set last_sync_at=now()-interval '3 minutes' where installation_id=$1",[linked]);
          assert.equal(await scalar("select public.protect_scan_health($1) as value",[other]),0);
          assert.equal(await scalar("select public.protect_scan_health($1) as value",[org]),1);
          assert.equal(await scalar("select public.protect_scan_health($1) as value",[org]),0);
          assert.equal((await statuses()).find(i=>i.closure===null)?.cause,"installation");
          await updated(6,"confirmed");
          assert.equal((await statuses()).find(i=>i.cause==="installation")?.recovery_samples,1);
          await updated(7,"confirmed");
          assert.equal((await statuses()).find(i=>i.cause==="installation")?.closure,"restored");
          // A heartbeat returning between scans still preserves the previous missed-contact interval.
          await db.query("update public.protect_installation_health set last_sync_at=now()-interval '3 minutes' where installation_id=$1",[linked]);
          await updated(8,"confirmed");
          assert.equal((await statuses()).find(i=>i.closure===null)?.recovery_samples,1);
          await updated(9,"confirmed");
          assert.equal((await statuses()).filter(i=>i.cause==="installation"&&i.closure==="restored").length,2);
          assert.equal(await scalar("select public.protect_daily_report_claim_run($1) as value",[other]),null);
          const report = await scalar<{id:string;token:string;date:string}>("select public.protect_daily_report_claim_run($1) as value",[org]);
          assert.ok(report.id);
          const reportDate = new Date(Date.parse(report.date + "T00:00:00Z") - 172_800_000).toISOString().slice(0,10);
          const bounds = (await db.query<{start: Date; end: Date}>(
            "select $1::date::timestamp at time zone 'America/Sao_Paulo' as start,($1::date+1)::timestamp at time zone 'America/Sao_Paulo' as end",[reportDate])).rows[0];
          await db.query("update public.protect_devices set registered_at=$1::timestamptz - interval '1 hour' where device_id=$2",[bounds.start,terminal]);
          await db.query("insert into public.protect_report_contact_days values($1,$2,$3,$4)",[org,site,reportDate,bounds.start]);
          await db.query("insert into public.protect_health_incidents(organization_id,site_id,installation_id,cause,started_at,ended_at,closure) values($1,$2,$3,'network',$4::timestamptz-interval '5 minutes',$4::timestamptz+interval '5 minutes','restored')",[org,site,linked,bounds.end]);
          await db.query("insert into public.protect_occurrences (id,organization_id,site_id,installation_id,device_id,device_name,kind,observed_at) values ($1,$2,$3,$4,$5,'Caixa','absent',$6::timestamptz + interval '10 minutes'),($7,$2,$3,$4,$5,'Caixa','returned',$6::timestamptz+interval '15 minutes')",
            [randomUUID(),org,site,linked,terminal,bounds.start,randomUUID()]);
          const summary = await scalar<{devices:number;contact:boolean;absences:number;returns:number;outageSeconds:number;absenceSeconds:number}[]>(
            "select public.protect_daily_report_internal($1,$2,$3) as value",[org,site,reportDate]);
          assert.deepEqual(summary.map(s=>[s.devices,s.contact,s.absences,s.returns,s.outageSeconds,s.absenceSeconds]),[[1,true,1,1,300,300]]);
          assert.equal(await scalar("select public.daily_report_finish_run($1,$2,'{}',array['protect'],true,true) as value",[report.id,report.token]),true);
          assert.equal(await scalar("select public.daily_report_claim_run() as value"),null);
          assert.equal(await scalar("select public.daily_report_claim_delivery() as value"),null);
          assert.equal(await scalar("select public.protect_daily_report_claim_delivery(null,$1) as value",[org]),null);
          const app = "1cb0d906-83af-45b4-9763-38e4cc01cf4e";
          const deviceBinding = randomUUID();
          const authSession = randomUUID();
          const pushSubscription = randomUUID();
          await db.exec("reset role");
          try {
            await db.query("insert into auth.sessions values($1,$2,now()+interval '1 day','aal2')",[authSession,owner]);
            await db.query("insert into private.aviso_push_devices values('https://monitoria.cam',$1,1,$2,$3,$4,'fixture',$5,null,now()+interval '1 day')",
              [deviceBinding,org,owner,app,authSession]);
            await db.query("insert into public.aviso_push_bindings values('https://monitoria.cam',$1,1,$2,$3,$4,'fixture',$5,null,now()+interval '1 day')",
              [deviceBinding,org,owner,app,pushSubscription]);
          } finally { await db.exec("set role service_role"); }
          await db.query("insert into public.daily_report_preferences(organization_id,user_id,enabled,send_at) values($1,$2,true,'00:00')",[org,owner]);
          assert.deepEqual((await db.query("select * from public.protect_report_work_recipients()")).rows, [{ organization_id: org, user_id: owner }]);
          const protectivePush = await scalar<{reportId:string;token:string} | null>(
            "select public.protect_daily_report_claim_delivery($1,$2) as value",[owner,org]);
          assert.equal(protectivePush?.reportId,report.id);
          assert.deepEqual((await db.query("select * from public.protect_report_work_recipients()")).rows, []);
          assert.equal(await scalar("select public.daily_report_confirm_delivery($1,$2,$3,array[$4]::uuid[]) as value",
            [report.id,owner,protectivePush?.token,pushSubscription]),true);
          assert.equal(await scalar("select public.daily_report_claim_delivery($1,$2) as value",[owner,org]),null);

          await db.exec("reset role");
          try { await db.query("insert into public.camera_entitlements(organization_id,assistant_access_allowed,metadata_retention_days) values($1,true,7)",[org]); }
          finally { await db.exec("set role service_role"); }
          const camera = await scalar<{id:string;token:string}>("select public.daily_report_claim_run() as value");
          assert.notEqual(camera.id,report.id);
          assert.equal(await scalar("select public.daily_report_finish_run($1,$2,'{}',array['protect'],true,true) as value",[camera.id,camera.token]),false);
          assert.equal(await scalar("select public.daily_report_finish_run($1,$2,'{}',array['conventional'],true,true) as value",[camera.id,camera.token]),true);
          const cameraPush=await scalar<{reportId:string;token:string} | null>("select public.daily_report_claim_delivery() as value");
          assert.equal(cameraPush?.reportId,camera.id);
          await db.exec("reset role");
          try { await db.query("update public.camera_entitlements set assistant_access_allowed=false where organization_id=$1",[org]); }
          finally { await db.exec("set role service_role"); }
          assert.equal(await scalar("select public.daily_report_confirm_delivery($1,$2,$3,array[$4]::uuid[]) as value",
            [camera.id,owner,cameraPush?.token,pushSubscription]),false);
          await db.exec("reset role; set role authenticated");
          try {
            await db.query("select set_config('test.actor',$1,false),set_config('test.aal','aal2',false)",[owner]);
            assert.equal(await scalar("select count(*)::int as value from public.protect_daily_report_history($1)",[org]),1);
            assert.equal(await scalar("select public.protect_daily_report($1,$2,$3) as value",[other,foreign,report.date]),null);
            await assert.rejects(() => db.query("select public.protect_scan_health($1)",[org]),/permission denied/);
          } finally { await db.exec("reset role; set role service_role"); }
        });
        await sync(6, monthly, [resumed], "interrupted");
        assert.equal((await current()).state, "unknown");
        await sync(7, monthly, [resumed], "confirmed", 10);
        assert.equal((await current()).state, "unknown");
        await sync(8, monthly, [], "unknown", Math.floor(Date.now() / 1000), false);
        assert.equal((await current()).removed_at, null);
        await sync(9, monthly, [], "unknown", 10);
        assert.equal((await current()).removed_at, null);
        const repair = (await sync(10))!.commands[0];
        assert.equal(repair.name, "Balcão");
        assert.equal(repair.revision, resume.revision);
        assert.equal((await current()).state, "unknown");
        await sync(11, monthly, []);
        assert.equal((await current()).removed_at, null);
        await sync(12, monthly, [], "unknown", Math.floor(Date.now() / 1000), true, [id]);
        assert.ok((await current()).removed_at);
        assert.equal((await sync(13))?.commands[0].removed, true);
        assert.ok((await current()).removed_at);
        await db.query("update public.protect_subscriptions set paid_until = now() - interval '1 minute' where site_id = $1", [monthly]);
        await db.exec("reset role; set role authenticated");
        try {
          await db.query("select set_config('test.actor',$1,false), set_config('test.aal','aal2',false)", [viewer]);
          assert.equal((await db.query("select device_id from public.protect_devices")).rows.length, 0);
          assert.equal((await db.query("select installation_id from public.protect_installation_health")).rows.length, 0);
          await assert.rejects(() => sync(9), /permission denied/);
        } finally { await db.exec("reset role; set role service_role"); }
      });
      const setup = await config();
      assert.equal(setup.site_id, monthly);
      assert.equal(setup.site_name, "Loja de teste");
      assert.equal(setup.mode, "setup");
      assert.equal(setup.monitoring_until, null);

      await db.query("update public.protect_subscriptions set paid_until = now() + interval '2 minutes' where site_id = $1", [monthly]);
      const monitoring = await config();
      const paid = await db.query<{ paid_until: Date }>("select paid_until from public.protect_subscriptions where site_id = $1", [monthly]);
      assert.equal(monitoring.mode, "monitoring");
      assert.equal(monitoring.monitoring_until?.getTime(), paid.rows[0].paid_until.getTime());
      assert.ok(paid.rows[0].paid_until.getTime() - monitoring.checked_at.getTime() <= 120_000);
      await db.query("update public.protect_subscriptions set paid_until = now() - interval '1 minute' where site_id = $1", [monthly]);
      assert.equal((await config()).mode, "setup");

      await assert.rejects(() => db.query("select public.protect_revoke_installation($1,$2,$3)", [org, monthly, viewer]), /protect_pairing_forbidden/);
      await db.query("select public.protect_revoke_installation($1,$2,$3)", [org, monthly, owner]);
      assert.equal(await config(), undefined);

      const expired = "d".repeat(64);
      await issue(monthly, owner, expired);
      await db.query("update public.protect_pairing_codes set expires_at = now() - interval '1 second' where code_hash = $1", [expired]);
      assert.equal(await exchange(expired), null);

      await db.exec("reset role; set role authenticated");
      try {
        await assert.rejects(() => config(), /permission denied/);
        await assert.rejects(() => db.query("select token_hash from public.protect_installations"), /permission denied/);
        await assert.rejects(() => db.query("select code_hash from public.protect_pairing_codes"), /permission denied/);
      } finally {
        await db.exec("reset role; set role service_role");
      }
    });
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('test.aal','aal2',false)");
    await db.query("select set_config('test.actor',$1,false)", [viewer]);
    assert.equal((await db.query("select site_id from public.protect_subscriptions")).rows.length, 0);
    await assert.rejects(() => db.query("select txid from public.protect_pix_charges"), /permission denied/);
    await assert.rejects(() => claim(org, owner), /permission denied/);
    await assert.rejects(() => activate(second, "payment-2", 4990, "2026-02-01T15:00:00Z"), /permission denied/);
    await db.query("select set_config('test.actor',$1,false)", [owner]);
    assert.equal((await db.query("select site_id from public.protect_subscriptions")).rows.length, 2);
    assert.equal((await db.query("select id from public.protect_orders where purpose = 'subscription'")).rows.length, 2);
    await db.query("select set_config('test.aal','aal1',false)");
    assert.equal((await db.query("select site_id from public.protect_subscriptions")).rows.length, 0);
    assert.equal((await db.query("select id from public.protect_orders")).rows.length, 0);
    assert.equal((await db.query("select site_id from public.protect_order_sites")).rows.length, 0);
    await db.exec("reset role; set role service_role");
    await t.test("Pix worker leases one scoped check and settles an expired code without issuing a second charge", async () => {
      const appointment = await order(selection);
      const overlapping = await order([selection[0]]);
      const scalar = async <T,>(sql: string, args: unknown[] = []) =>
        (await db.query<{ result: T }>(sql, args)).rows[0]?.result;
      const issue = (id: string) => scalar<boolean>("select public.protect_claim_pix_charge($1,$2,$3) as result",[id,org,owner]);
      assert.equal(await issue(appointment),true);
      assert.equal(await issue(appointment),false);
      await assert.rejects(() => issue(overlapping),/protect_pix_already_open/);
      const txid = "a".repeat(31);
      const bank = "E" + "b".repeat(31);
      await db.query("update public.protect_pix_charges set status='pending',txid=$1,copy_code='fixture',expires_at=now()-interval '1 hour' where order_id=$2",[txid,appointment]);
      await assert.rejects(() => issue(overlapping),/protect_pix_already_open/);
      const take = async (tenant = org, target: string | null = null) =>
        (await db.query<{order_id:string;txid:string;amount_cents:number;check_token:string}>(
          "select * from public.protect_claim_pix_checks($1,$2,5)",[tenant,target])).rows;
      assert.deepEqual(await take(other,appointment),[]);
      const first = (await take(org,appointment))[0];
      assert.equal(first.txid,txid);
      assert.equal(first.amount_cents,54980);
      assert.deepEqual(await take(org,appointment),[]);
      const paidAt = new Date().toISOString();
      const settle = (tenant: string, token: string, actual: string, payment = bank) =>
        scalar<boolean>("select public.protect_settle_verified_pix($1,$2,$3,$4,54980,$5,$6) as result",
          [tenant,appointment,token,actual,payment,paidAt]);
      assert.equal(await settle(other,first.check_token,txid),false);
      assert.equal(await settle(org,randomUUID(),txid),false);
      assert.equal(await settle(org,first.check_token,"b".repeat(31)),false);
      assert.equal(await scalar("select public.protect_finish_pix_check($1,$2,$3,'bank_unavailable') as result",[org,appointment,first.check_token]),true);
      assert.deepEqual(await take(),[]);
      await db.query("update public.protect_pix_charges set next_check_at=now()-interval '1 second' where order_id=$1",[appointment]);
      const second = (await take()).find(item=>item.order_id===appointment);
      assert.ok(second);
      assert.notEqual(second.check_token,first.check_token);
      assert.equal(await settle(org,first.check_token,txid),false);
      assert.equal(await settle(org,second.check_token,txid),true);
      const dates = async () => (await db.query<{site_id:string;paid_until:Date}>("select site_id,paid_until from public.protect_subscriptions order by site_id")).rows;
      const renewed = await dates();
      assert.ok(renewed.every(row=>row.paid_until.getTime()>Date.parse(paidAt)));
      assert.equal(await settle(org,second.check_token,txid),true);
      assert.equal(await settle(org,second.check_token,txid,"E"+"c".repeat(31)),false);
      assert.deepEqual(await dates(),renewed);
      assert.equal(await scalar("select status as result from public.protect_pix_charges where order_id=$1",[appointment]),"paid");
      assert.equal(await scalar("select copy_code as result from public.protect_pix_charges where order_id=$1",[appointment]),null);

      const unpaidOrder=await order([selection[1]]);
      const replacement=await order([selection[1]]);
      assert.equal(await issue(unpaidOrder),true);
      await db.query("update public.protect_pix_charges set status='pending',txid=$1,copy_code='fixture',expires_at=now()-interval '5 minutes' where order_id=$2",["c".repeat(31),unpaidOrder]);
      await assert.rejects(() => issue(replacement),/protect_pix_already_open/);
      const unpaid = (await take(org,unpaidOrder))[0];
      assert.equal(await scalar("select public.protect_finish_pix_check($1,$2,$3,'closed_unpaid') as result",[org,unpaidOrder,unpaid.check_token]),true);
      assert.equal(await issue(replacement),true);

      assert.equal(await issue(overlapping),true);
      await db.query("update public.protect_pix_charges set created_at=now()-interval '61 seconds' where order_id=$1",[overlapping]);
      assert.equal(await scalar("select public.protect_flag_unconfirmed_pix($1) as result",[org]),1);
      assert.equal(await issue(overlapping),false);
      assert.deepEqual(await take(org,overlapping),[]);
      assert.equal(await scalar("select review_reason as result from public.protect_pix_charges where order_id=$1",[overlapping]),"issuance_unconfirmed");

      const creditOrder=await scalar<string>("select public.protect_buy_credits($1,$2,$3,$4,'assistant_pack_100') as result",
        [org,monthly,owner,randomUUID()]);
      assert.equal(await issue(creditOrder),true);
      const creditTxid="d".repeat(31);
      const creditReference="E"+"d".repeat(31);
      await db.query("update public.protect_pix_charges set status='pending',txid=$1,copy_code='fixture' where order_id=$2",[creditTxid,creditOrder]);
      const credit=(await take(org,creditOrder))[0];
      const settleCredit=(reference:string)=>scalar<boolean>("select public.protect_settle_verified_pix($1,$2,$3,$4,1990,$5,now()) as result",
        [org,creditOrder,credit.check_token,creditTxid,reference]);
      await assert.rejects(() => settleCredit(bank),/duplicate key/);
      assert.equal(await settleCredit(creditReference),true);
      assert.deepEqual(await dates(),renewed);

      await db.exec("reset role; set role authenticated");
      try {
        await assert.rejects(() => take(), /permission denied/);
        await assert.rejects(() => settle(org,second.check_token,txid), /permission denied/);
      } finally { await db.exec("reset role; set role service_role"); }
    });
  } finally {
    await db.close();
  }
});

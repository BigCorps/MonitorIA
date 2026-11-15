import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
export const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
export const fixtureSql = `
    create schema auth; create schema private;
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public,private,auth to authenticated,service_role;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.user',true),'')::uuid$$;
    create function auth.role() returns text language sql as $$select current_setting('test.role',true)$$;
    create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('aal',coalesce(nullif(current_setting('test.aal',true),''),'aal1'))$$;
    create function private.user_effective_mfa_required(u uuid) returns boolean language sql as $$select coalesce(current_setting('test.require_mfa',true),'')='true'$$;
    create function private.require_monitoria_service_role() returns void language plpgsql as $$begin if auth.role() is distinct from 'service_role' then raise exception 'service_role_required'; end if; end$$;
    create table auth.users(id uuid primary key);
    create table public.organizations(id uuid primary key);
    create table public.organization_members(organization_id uuid,user_id uuid,role text);
    create function private.is_org_member(o uuid) returns boolean language sql security definer as $$select exists(select 1 from public.organization_members where organization_id=o and user_id=auth.uid())$$;
    create table public.sites(id uuid primary key default gen_random_uuid(),organization_id uuid,name text);
    create table public.agents(id uuid primary key default gen_random_uuid(),organization_id uuid,site_id uuid,name text,status text,version text,platform text,architecture text,agent_token_hash text,metadata jsonb default '{}',last_heartbeat_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
    create table public.cameras(id uuid primary key default gen_random_uuid(),organization_id uuid,site_id uuid,name text,status text,pairing_status text,paired_at timestamptz,analysis_plan_code text default 'standard',capture_interval_seconds numeric default 1,consolidation_interval_seconds integer default 60,motion_start_threshold numeric default 1,motion_continue_threshold numeric default 0.25,event_close_after_seconds integer default 30,monitoring_goals jsonb default '[]',unique(organization_id,id));
    create table public.agent_cameras(agent_id uuid,camera_id uuid,enabled boolean,updated_at timestamptz default now(),primary key(agent_id,camera_id));
    create table public.camera_profiles(id uuid primary key default gen_random_uuid(),organization_id uuid,camera_id uuid,version integer,is_active boolean);
    create table public.agent_pairing_codes(id uuid primary key default gen_random_uuid(),organization_id uuid,site_id uuid,camera_id uuid,code_hash text unique,created_by uuid,expires_at timestamptz,used_at timestamptz,revoked_at timestamptz,used_by_agent_id uuid);
    create table public.audit_logs(organization_id uuid,actor_user_id uuid,action text,entity_type text,entity_id text,metadata jsonb);
    create table public.trial_runs(id uuid primary key default gen_random_uuid(),organization_id uuid,camera_id uuid,agent_id uuid,started_by uuid,status text,capture_started_at timestamptz,capture_ends_at timestamptz,trial_mode text default 'standard',selected_plan_code text default 'standard');
    create table public.discovery_runs(id uuid primary key default gen_random_uuid(),organization_id uuid,site_id uuid,agent_id uuid,status text);
    create table public.trial_run_cameras(agent_id uuid,camera_id uuid,trial_run_id uuid,organization_id uuid,selected_plan_code text,status text);
    create table public.trial_device_fingerprints(fingerprint_hash text primary key,organization_id uuid);
    create table public.storage_assets(organization_id uuid,camera_id uuid,status text,deleted_at timestamptz,kind text,captured_at timestamptz);
    create table public.billing_invoices(organization_id uuid,status text);
    create table public.billing_pix_payments(organization_id uuid,status text);
    create table public.camera_subscriptions(organization_id uuid,camera_id uuid,status text);
    insert into auth.users values('${uuid(1)}'),('${uuid(2)}'),('${uuid(3)}'),('${uuid(4)}');
    insert into public.organizations values('${uuid(10)}'),('${uuid(20)}');
    insert into public.organization_members values('${uuid(10)}','${uuid(1)}','owner'),('${uuid(20)}','${uuid(2)}','owner'),('${uuid(10)}','${uuid(4)}','viewer');
    insert into public.sites values('${uuid(100)}','${uuid(10)}','Cliente A'),('${uuid(200)}','${uuid(20)}','Cliente B');
    select set_config('test.role','service_role',false);
  `;
export async function assistedDb() {
  const db = new PGlite();
  await db.exec(fixtureSql);
  await db.exec(readFileSync(new URL("../../supabase/migrations/20260801170510_mfa_rls_enforcement.sql", import.meta.url), "utf8").split("do $$")[0]);
  for (const file of [
    "20260801184215_trial_readiness_and_eligibility.sql",
    "20260828195500_repair_pairing_preserves_cameras.sql",
    "20261114231034_cloud_assisted_onboarding.sql",
    "20261114233907_cloud_assisted_gateway_qualification.sql",
    "20261115152517_cloud_assisted_trial_tracking_mfa_fix.sql",
  ]) {
    await db.exec(
      readFileSync(
        new URL(`../../supabase/migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  }
  // Exercise the real device antifraud function without its unrelated registration trigger fixture.
  await db.exec(
    readFileSync(
      new URL(
        "../../supabase/migrations/20260801185628_trial_device_fingerprint_enforcement.sql",
        import.meta.url,
      ),
      "utf8",
    ).split(
      "create or replace function private.register_monitoria_trial_fingerprint()",
    )[0],
  );
  return db;
}

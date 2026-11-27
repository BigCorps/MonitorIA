import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";

export async function installMosaicDatabaseFixture(db: PGlite) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table organizations(id uuid primary key);
    create table vip_projects(id uuid primary key, organization_id uuid references organizations, status text);
    create schema private;
    create table sites(id uuid primary key, organization_id uuid references organizations);
    create table agents(id uuid primary key, organization_id uuid references organizations, site_id uuid, status text,
      name text, version text, platform text, architecture text, agent_token_hash text);
    create table agent_pairing_codes(organization_id uuid references organizations, site_id uuid references sites,
      expires_at timestamptz, used_at timestamptz, revoked_at timestamptz);
    create table agent_installation_keys(agent_id uuid primary key references agents, key_id text unique, public_key_pem text);
    create table agent_installation_nonces(agent_id uuid references agents, nonce text, timestamp_ms bigint, primary key(agent_id,nonce));
    create table cameras(id uuid primary key, organization_id uuid references organizations, site_id uuid, status text, name text not null default 'Synthetic camera');
    create table agent_cameras(agent_id uuid references agents, camera_id uuid references cameras, enabled boolean, primary key(agent_id,camera_id));
    create unique index agent_cameras_one_enabled_per_camera_idx on agent_cameras(camera_id) where enabled;
    create table vip_project_cameras(project_id uuid references vip_projects, organization_id uuid references organizations,
      camera_id uuid references cameras, status text, primary key(project_id,camera_id));
    create table trial_runs(id uuid primary key, organization_id uuid references organizations, vip_project_id uuid references vip_projects,
      status text, capture_started_at timestamptz, capture_ends_at timestamptz);
    create table trial_run_cameras(trial_run_id uuid references trial_runs, camera_id uuid references cameras,
      organization_id uuid references organizations, status text);
    create table camera_entitlements(camera_id uuid references cameras, organization_id uuid references organizations,
      monitoring_allowed boolean, plan_code text, access_source text, trial_run_id uuid references trial_runs);
    create table usage_events(id bigint generated always as identity primary key, organization_id uuid references organizations,
      provider text, model text, input_tokens integer, cached_input_tokens integer, output_tokens integer,
      reasoning_tokens integer, estimated_cost_usd numeric, analysis_plan_code text, metadata jsonb);
    grant select, insert, update, delete on all tables in schema public to service_role;
  `);
  const migration = await readFile(new URL("../../supabase/migrations/20261125193000_vip_mosaic_pilot.sql", import.meta.url), "utf8");
  await db.exec(migration);
  for (const file of ["20261125194000_vip_mosaic_pairing.sql", "20261125194500_vip_mosaic_group_registration.sql", "20261126162539_vip_mosaic_configuration.sql", "20261126164949_vip_mosaic_evidence.sql"]) {
    await db.exec(await readFile(new URL("../../supabase/migrations/" + file, import.meta.url), "utf8"));
  }
}

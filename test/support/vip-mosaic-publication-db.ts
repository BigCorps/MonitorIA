import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";

async function migration(name: string) {
  return readFile(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8");
}

/** Compact schema with the real shared event finalizer and retention routines. */
export async function installMosaicPublicationFixture(db: Pick<PGlite, "exec">) {
  await db.exec(`
    grant usage on schema private to service_role;
    create schema storage;
    create table storage.objects(bucket_id text, name text);
    alter table storage.objects enable row level security;
    create type public.asset_kind as enum ('analysis_frame','event_keyframe','preserved_clip');
    create type public.analysis_job_status as enum ('queued','processing','completed','failed','cancelled');
    create type public.review_status as enum ('not_required','pending');
    create type public.trial_run_status as enum ('running','converted');
    alter table public.trial_runs add column purge_after timestamptz;
    alter table public.cameras add column short_memory_enabled boolean not null default false,
      add column vehicle_memory_enabled boolean not null default false,
      add column source_kind text not null default 'live_camera';
    create table public.camera_profiles(
      id uuid primary key default gen_random_uuid(), organization_id uuid, camera_id uuid,
      version integer not null, is_active boolean not null
    );
    create table public.analysis_jobs(
      id uuid primary key default gen_random_uuid(), organization_id uuid not null, camera_id uuid not null,
      status public.analysis_job_status not null, started_at timestamptz, ended_at timestamptz,
      profile_id uuid, profile_version integer, analysis_plan_code text, retention_snapshot jsonb, trial_run_id uuid,
      local_metrics jsonb, agent_event_id uuid, source_agent_id uuid, capture_session_id uuid,
      provider text, model text, response_id text, input_tokens integer, output_tokens integer, latency_ms integer,
      last_error text, updated_at timestamptz
    );
    create table public.events(
      id uuid primary key default gen_random_uuid(), organization_id uuid, site_id uuid, camera_id uuid,
      analysis_job_id uuid unique, profile_id uuid, profile_version integer, schema_version text,
      started_at timestamptz, ended_at timestamptz, primary_event_type text, summary text,
      confidence numeric, requires_review boolean, review_status public.review_status, review_reasons jsonb,
      zone_ids uuid[], tags text[], analyzed_payload jsonb, expires_at timestamptz, updated_at timestamptz,
      retention_snapshot jsonb, trial_run_id uuid, deleted_at timestamptz
    );
    create table public.storage_assets(
      id uuid primary key default gen_random_uuid(), organization_id uuid, camera_id uuid,
      analysis_job_id uuid, event_id uuid, kind public.asset_kind, status text, bucket text, storage_path text,
      mime_type text, byte_size bigint, content_sha256 text, captured_at timestamptz, expires_at timestamptz,
      frame_label text, retention_class text, deleted_at timestamptz, width integer, height integer,
      trial_run_id uuid, retention_snapshot jsonb, created_at timestamptz default now(),
      unique(bucket,storage_path)
    );
    create table public.camera_plan_catalog(code text primary key, is_active boolean, metadata_retention_days integer,
      long_term_keyframes integer, temporary_frame_days integer, clip_enabled boolean, clip_duration_seconds integer,
      clip_retention_days integer);
    insert into public.camera_plan_catalog values ('intensive',true,90,3,3,true,180,30);
    alter table public.usage_events add column camera_id uuid, add column analysis_job_id uuid;
    grant select, insert, update, delete on all tables in schema public to service_role;
  `);
  const retention = await migration("20260802002147_retention_asset_classification_schema.sql");
  await db.exec(retention.slice(retention.indexOf("create or replace function private.monitoria_retention_snapshot")));
  const shared = await migration("20260728233000_continuous_event_analysis.sql");
  await db.exec(shared.slice(shared.indexOf("create or replace function public.complete_agent_analysis_job"),
    shared.indexOf("revoke all on function public.complete_agent_analysis_job")));
  await db.exec(await migration("20260802002206_retention_event_and_asset_triggers.sql"));
  await db.exec(await migration("20260802002229_retention_job_reclassification.sql"));
  await db.exec(await migration("20261129014240_vip_mosaic_publication.sql"));
  await db.exec(await migration("20261129014241_vip_mosaic_operational_delivery.sql"));
}

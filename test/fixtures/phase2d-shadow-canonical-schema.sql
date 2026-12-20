-- Minimal disposable schema matching the fields exercised by the canonical
-- migration functions and the candidate. No real data, credentials or network.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text PRIMARY KEY,public boolean NOT NULL);
CREATE TABLE storage.objects(bucket_id text,name text,version text,updated_at timestamptz,metadata jsonb,PRIMARY KEY(bucket_id,name));
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
-- Membership is deliberately denied; the tests exercise service_role only.
CREATE FUNCTION private.is_org_member(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE public.cameras(id uuid PRIMARY KEY,organization_id uuid NOT NULL,site_id uuid NOT NULL,pairing_status text NOT NULL,source_kind text NOT NULL,analysis_plan_code text);
CREATE TABLE public.agents(id uuid PRIMARY KEY,organization_id uuid NOT NULL,site_id uuid NOT NULL,status text NOT NULL);
CREATE TABLE public.agent_cameras(agent_id uuid,camera_id uuid,enabled boolean NOT NULL,PRIMARY KEY(agent_id,camera_id));
CREATE TABLE public.camera_profiles(id uuid PRIMARY KEY,organization_id uuid NOT NULL,camera_id uuid NOT NULL,is_active boolean NOT NULL);
CREATE UNIQUE INDEX fixture_active_profile ON public.camera_profiles(camera_id) WHERE is_active;
CREATE TABLE public.camera_zones(id uuid PRIMARY KEY,organization_id uuid NOT NULL,camera_profile_id uuid NOT NULL,name text NOT NULL,zone_type text NOT NULL,polygon jsonb NOT NULL);
CREATE TABLE public.agent_pdv_modules(id uuid PRIMARY KEY,agent_id uuid UNIQUE NOT NULL,organization_id uuid NOT NULL,site_id uuid NOT NULL,provider text NOT NULL,branch_code text NOT NULL,activated_at timestamptz,sales_visible_from timestamptz,revision bigint NOT NULL,enabled boolean NOT NULL,paused boolean NOT NULL);
CREATE TABLE public.agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid NOT NULL,zone_id uuid NOT NULL,PRIMARY KEY(module_id,terminal_id));
CREATE TABLE public.agent_pdv_receipts(module_id uuid,sale_id text,terminal_id text NOT NULL,revision bigint NOT NULL,receipt jsonb NOT NULL,sale_received_at timestamptz NOT NULL,PRIMARY KEY(module_id,sale_id));
CREATE TABLE public.pdv_temporal_gates(organization_id uuid PRIMARY KEY,enabled boolean NOT NULL);
CREATE TABLE public.billing_accounts(organization_id uuid PRIMARY KEY,entitlement_enforcement_enabled boolean NOT NULL);
CREATE TABLE public.camera_subscriptions(camera_id uuid PRIMARY KEY,organization_id uuid NOT NULL,plan_code text NOT NULL,price_version_id uuid NOT NULL,status text NOT NULL,current_period_start timestamptz,current_period_end timestamptz,grace_ends_at timestamptz);
CREATE TABLE public.camera_plan_catalog(code text PRIMARY KEY,metadata_retention_days smallint,long_term_keyframes smallint,temporary_frame_days smallint,maximum_analysis_frames smallint,maximum_escalation_percent smallint,clip_enabled boolean,clip_duration_seconds smallint,clip_retention_days smallint);
CREATE TABLE public.vip_project_cameras(camera_id uuid,organization_id uuid,project_id uuid,status text);
CREATE TABLE public.vip_projects(id uuid PRIMARY KEY,organization_id uuid,status text);
CREATE TABLE public.vip_contracts(project_id uuid,organization_id uuid,status text,activated_at timestamptz,created_at timestamptz,base_period_start timestamptz,base_period_end timestamptz,metadata jsonb);
CREATE TABLE public.trial_runs(id uuid PRIMARY KEY,organization_id uuid,camera_id uuid,selected_plan_code text,status text,created_at timestamptz,capture_started_at timestamptz,capture_ends_at timestamptz,exploration_ends_at timestamptz,purge_after timestamptz);
CREATE TABLE public.trial_run_cameras(trial_run_id uuid,camera_id uuid,organization_id uuid,status text,selected_plan_code text);
CREATE TABLE public.pdv_sale_clips(
 id uuid PRIMARY KEY,organization_id uuid NOT NULL,camera_id uuid NOT NULL,agent_id uuid NOT NULL,zone_id uuid NOT NULL,analysis_zone_id uuid,local_module_id uuid,legacy_organization_id uuid,
 branch_code text NOT NULL,terminal_id text NOT NULL,sale_id text NOT NULL,part_index int NOT NULL,part_count int NOT NULL,
 requested_start_at timestamptz NOT NULL,requested_end_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,byte_size int,content_sha256 text,actual_duration_seconds numeric,
 display_gallery jsonb,status text NOT NULL,analysis_state text NOT NULL,visual_submitted boolean NOT NULL,analysis_saved_at timestamptz,ready_at timestamptz,claim_token uuid,lease_expires_at timestamptz
);
GRANT USAGE ON SCHEMA public,auth,private TO service_role;
GRANT SELECT,UPDATE ON ALL TABLES IN SCHEMA public TO service_role;

GRANT USAGE ON SCHEMA storage TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA storage TO service_role;

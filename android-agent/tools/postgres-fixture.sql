-- Synthetic dependency fixture only: not a production schema clone.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA private; CREATE SCHEMA auth;
CREATE TABLE public.organizations(id uuid PRIMARY KEY);
CREATE TABLE public.sites(id uuid PRIMARY KEY,organization_id uuid NOT NULL REFERENCES organizations(id));
CREATE TABLE public.vip_projects(id uuid PRIMARY KEY,organization_id uuid REFERENCES organizations(id));
CREATE TABLE public.agents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,site_id uuid,name text,status text DEFAULT 'pending',version text,platform text,architecture text,agent_token_hash text UNIQUE,metadata jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
CREATE TABLE public.cameras(id uuid PRIMARY KEY,organization_id uuid,site_id uuid,name text,analysis_plan_code text DEFAULT 'standard',capture_interval_seconds numeric DEFAULT 1,consolidation_interval_seconds integer DEFAULT 30,motion_start_threshold numeric DEFAULT 6,motion_continue_threshold numeric DEFAULT 3,event_close_after_seconds integer DEFAULT 6,monitoring_goals jsonb DEFAULT '[]',pairing_status text,status text,paired_at timestamptz);
CREATE TABLE public.agent_cameras(agent_id uuid REFERENCES agents(id),camera_id uuid REFERENCES cameras(id),enabled boolean,updated_at timestamptz DEFAULT now(),PRIMARY KEY(agent_id,camera_id));
CREATE UNIQUE INDEX enabled_camera ON agent_cameras(camera_id) WHERE enabled;
CREATE TABLE public.agent_pairing_codes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,site_id uuid,camera_id uuid,code_hash text UNIQUE,used_at timestamptz,revoked_at timestamptz,expires_at timestamptz,used_by_agent_id uuid);
CREATE TABLE public.trial_runs(id uuid PRIMARY KEY,agent_id uuid,organization_id uuid,status text);
GRANT USAGE ON SCHEMA public,private TO service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
INSERT INTO organizations VALUES ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222');
INSERT INTO sites VALUES ('33333333-3333-4333-8333-333333333333','11111111-1111-4111-8111-111111111111'),('44444444-4444-4444-8444-444444444444','22222222-2222-4222-8222-222222222222');
INSERT INTO cameras(id,organization_id,site_id,name) VALUES ('55555555-5555-4555-8555-555555555555','11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','Synthetic A'),('66666666-6666-4666-8666-666666666666','22222222-2222-4222-8222-222222222222','44444444-4444-4444-8444-444444444444','Synthetic B');

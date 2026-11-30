BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TABLE public.android_recovery_commands (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
 agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
 issued_by uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('diagnostics','restart_capture','recover_video','economy_on','economy_auto')),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','delivered','acknowledged','expired')),
 result text CHECK(result IN ('accepted','deferred','rejected','interrupted')),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 delivered_at timestamptz,
 acknowledged_at timestamptz,
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '10 minutes'),
 CHECK(status<>'acknowledged' OR (result IS NOT NULL AND acknowledged_at IS NOT NULL))
);
ALTER TABLE public.android_recovery_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.android_recovery_commands FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON TABLE public.android_recovery_commands TO service_role;
CREATE UNIQUE INDEX android_recovery_one_pending_per_agent ON public.android_recovery_commands(agent_id) WHERE status IN ('queued','delivered');
CREATE INDEX android_recovery_command_history ON public.android_recovery_commands(organization_id,site_id,agent_id,created_at DESC);
COMMIT;

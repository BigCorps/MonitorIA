-- Private operator queue, initially empty. Never grants customer dispatch rights.
CREATE TABLE private.aviso_admin_push_tests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 user_id uuid NOT NULL REFERENCES auth.users(id),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 requested_day date NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date,
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '1 hour',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','processing','sending','finished')),
 reserved_count integer NOT NULL DEFAULT 0 CHECK(reserved_count BETWEEN 0 AND 3),
 reserved_at timestamptz,
 finished_at timestamptz,
 results jsonb,
 CHECK(organization_id='389ebb56-fe15-440c-8ae6-7adeae1547c2'::uuid),
 CHECK(user_id='6d3aae50-5ba3-4d84-962a-e520764712eb'::uuid)
);
ALTER TABLE private.aviso_admin_push_tests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.aviso_admin_push_tests FROM PUBLIC,anon,authenticated,service_role;
CREATE UNIQUE INDEX aviso_admin_push_test_once_daily ON private.aviso_admin_push_tests(user_id,requested_day) WHERE reserved_count>0;

CREATE FUNCTION public.aviso_admin_push_test_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE r private.aviso_admin_push_tests; bindings jsonb;
BEGIN
 PERFORM private.require_monitoria_service_role();
 SELECT t.* INTO r FROM private.aviso_admin_push_tests t
 JOIN private.aviso_pilot_allowlist p ON p.organization_id=t.organization_id AND p.enabled
 JOIN public.organization_members m ON m.organization_id=t.organization_id AND m.user_id=t.user_id
 JOIN auth.users u ON u.id=t.user_id AND lower(u.email)='ith.almeida@gmail.com'
 WHERE t.status='pending' AND t.expires_at>clock_timestamp()
 AND EXISTS(SELECT 1 FROM private.aviso_runtime s WHERE s.singleton AND s.delivery_enabled AND s.global_daily_limit BETWEEN 1 AND 3)
 ORDER BY t.requested_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE private.aviso_admin_push_tests SET status='processing' WHERE id=r.id;
 SELECT coalesce(jsonb_agg(to_jsonb(b)),'[]'::jsonb) INTO bindings FROM (
  SELECT b.app_id,b.origin,b.subscription_id,b.external_alias FROM public.aviso_push_bindings b
  JOIN private.aviso_push_devices d ON d.origin=b.origin AND d.device_id=b.device_id
  JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id
  WHERE b.user_id=r.user_id AND b.organization_id=r.organization_id
   AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
   AND d.revoked_at IS NULL AND d.expires_at>clock_timestamp() AND d.user_id=b.user_id
   AND d.organization_id=b.organization_id AND d.generation=b.generation
   AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
   AND (NOT private.user_effective_mfa_required(s.user_id) OR s.aal='aal2')
  ORDER BY b.created_at DESC LIMIT 4
 ) b;
 RETURN jsonb_build_object('id',r.id,'bindings',bindings);
END $$;

CREATE FUNCTION public.aviso_admin_push_test_reserve(p_request uuid,p_count integer,p_subscriptions uuid[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE r private.aviso_admin_push_tests; quota integer; used integer;
 day_start timestamptz:=date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'invalid_test_count'; END IF;
 SELECT * INTO r FROM private.aviso_admin_push_tests WHERE id=p_request AND status='processing' AND expires_at>clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.organization_members m JOIN auth.users u ON u.id=m.user_id
  WHERE m.organization_id=r.organization_id AND m.user_id=r.user_id AND lower(u.email)='ith.almeida@gmail.com')
 THEN RETURN false; END IF;
 IF cardinality(p_subscriptions) IS DISTINCT FROM p_count OR
  (SELECT count(DISTINCT b.subscription_id) FROM public.aviso_push_bindings b
   JOIN private.aviso_push_devices d ON d.origin=b.origin AND d.device_id=b.device_id
   JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id
   WHERE b.subscription_id=ANY(p_subscriptions) AND b.user_id=r.user_id AND b.organization_id=r.organization_id
    AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
    AND d.revoked_at IS NULL AND d.expires_at>clock_timestamp() AND d.user_id=b.user_id
    AND d.organization_id=b.organization_id AND d.generation=b.generation
    AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
    AND (NOT private.user_effective_mfa_required(s.user_id) OR s.aal='aal2'))<>p_count
 THEN RETURN false; END IF;
 SELECT least(p.max_daily_messages,s.global_daily_limit,3) INTO quota
 FROM private.aviso_pilot_allowlist p CROSS JOIN private.aviso_runtime s
 WHERE p.organization_id=r.organization_id AND p.enabled AND s.singleton AND s.delivery_enabled
 FOR UPDATE OF p;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT count(*) INTO used FROM public.aviso_dispatches d WHERE d.organization_id=r.organization_id
 AND d.created_at>=day_start AND d.status NOT IN('failed','blocked','refunded');
 SELECT used+coalesce(sum(t.reserved_count),0) INTO used FROM private.aviso_admin_push_tests t
 WHERE t.organization_id=r.organization_id AND t.reserved_at>=day_start;
 IF used+p_count>quota THEN RETURN false; END IF;
 UPDATE private.aviso_admin_push_tests SET status='sending',reserved_count=p_count,reserved_at=clock_timestamp() WHERE id=r.id;
 RETURN true;
END $$;

CREATE FUNCTION public.aviso_admin_push_test_finish(p_request uuid,p_results jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
BEGIN
 PERFORM private.require_monitoria_service_role();
 IF jsonb_typeof(p_results)<>'array' OR octet_length(p_results::text)>4096 THEN RAISE EXCEPTION 'invalid_test_result'; END IF;
 UPDATE private.aviso_admin_push_tests SET status='finished',finished_at=clock_timestamp(),results=p_results
 WHERE id=p_request AND status IN('processing','sending');
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.aviso_admin_push_test_claim(),public.aviso_admin_push_test_reserve(uuid,integer,uuid[]),public.aviso_admin_push_test_finish(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_admin_push_test_claim(),public.aviso_admin_push_test_reserve(uuid,integer,uuid[]),public.aviso_admin_push_test_finish(uuid,jsonb) TO service_role;

-- Keep the existing pilot lock/cap, counting reserved test deliveries as well.
CREATE OR REPLACE FUNCTION private.aviso_pilot_dispatch_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE quota integer; used integer;
BEGIN
 SELECT p.max_daily_messages INTO quota FROM private.aviso_pilot_allowlist p
 WHERE p.organization_id=NEW.organization_id AND p.enabled=true FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'aviso_pilot_organization_not_authorized' USING ERRCODE='23514'; END IF;
 SELECT count(*) INTO used FROM public.aviso_dispatches d
 WHERE d.organization_id=NEW.organization_id
 AND d.created_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'
 AND d.status NOT IN ('failed','blocked','refunded');
 SELECT used+coalesce(sum(t.reserved_count),0) INTO used FROM private.aviso_admin_push_tests t
 WHERE t.organization_id=NEW.organization_id
 AND t.reserved_at>=date_trunc('day',clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
 IF used>=quota THEN RAISE EXCEPTION 'aviso_pilot_daily_cap' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

-- Pilot-only welcome, queued only after a durable binding confirmation.
ALTER TABLE private.aviso_admin_push_tests
 ADD COLUMN welcome_subscription_id uuid,
 ADD COLUMN welcome_app_id uuid,
 ADD CONSTRAINT aviso_welcome_target_pair CHECK((welcome_subscription_id IS NULL)=(welcome_app_id IS NULL));
DROP INDEX private.aviso_admin_push_test_once_daily;
CREATE UNIQUE INDEX aviso_admin_push_test_once_daily ON private.aviso_admin_push_tests(user_id,requested_day)
 WHERE reserved_count>0 AND welcome_subscription_id IS NULL;
CREATE UNIQUE INDEX aviso_push_welcome_once ON private.aviso_admin_push_tests(welcome_app_id,welcome_subscription_id)
 WHERE welcome_subscription_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.aviso_admin_push_test_claim() RETURNS jsonb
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
   AND (r.welcome_subscription_id IS NULL OR (b.subscription_id=r.welcome_subscription_id AND b.app_id=r.welcome_app_id))
   AND b.revoked_at IS NULL AND b.expires_at>clock_timestamp()
   AND d.revoked_at IS NULL AND d.expires_at>clock_timestamp() AND d.user_id=b.user_id
   AND d.organization_id=b.organization_id AND d.generation=b.generation
   AND (s.not_after IS NULL OR s.not_after>clock_timestamp())
   AND (NOT private.user_effective_mfa_required(s.user_id) OR s.aal='aal2')
  ORDER BY b.created_at DESC LIMIT 4
 ) b;
 RETURN jsonb_build_object('id',r.id,'bindings',bindings,'kind',CASE WHEN r.welcome_subscription_id IS NULL THEN 'admin_test' ELSE 'welcome' END);
END $$;


CREATE OR REPLACE FUNCTION public.aviso_admin_push_test_reserve(p_request uuid,p_count integer,p_subscriptions uuid[]) RETURNS boolean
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
 IF (r.welcome_subscription_id IS NOT NULL AND (p_count<>1 OR NOT r.welcome_subscription_id=ANY(p_subscriptions)))
 OR cardinality(p_subscriptions) IS DISTINCT FROM p_count OR
  (SELECT count(DISTINCT b.subscription_id) FROM public.aviso_push_bindings b
   JOIN private.aviso_push_devices d ON d.origin=b.origin AND d.device_id=b.device_id
   JOIN auth.sessions s ON s.id=d.session_id AND s.user_id=d.user_id
   WHERE (r.welcome_app_id IS NULL OR b.app_id=r.welcome_app_id) AND b.subscription_id=ANY(p_subscriptions) AND b.user_id=r.user_id AND b.organization_id=r.organization_id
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


CREATE FUNCTION private.aviso_queue_push_welcome() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
BEGIN
 IF NEW.user_id<>'6d3aae50-5ba3-4d84-962a-e520764712eb'::uuid
 OR NEW.organization_id<>'389ebb56-fe15-440c-8ae6-7adeae1547c2'::uuid
 OR NEW.revoked_at IS NOT NULL OR NEW.expires_at<=clock_timestamp()
 OR NEW.last_validated_at IS NULL
 OR NOT EXISTS(SELECT 1 FROM private.aviso_pilot_allowlist WHERE organization_id=NEW.organization_id AND enabled)
 THEN RETURN NEW; END IF;
 INSERT INTO private.aviso_admin_push_tests(organization_id,user_id,welcome_subscription_id,welcome_app_id)
 VALUES(NEW.organization_id,NEW.user_id,NEW.subscription_id,NEW.app_id)
 ON CONFLICT(welcome_app_id,welcome_subscription_id) WHERE welcome_subscription_id IS NOT NULL DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.aviso_queue_push_welcome() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER aviso_push_welcome_after_confirmation
 AFTER INSERT OR UPDATE OF last_validated_at ON public.aviso_push_bindings
 FOR EACH ROW EXECUTE FUNCTION private.aviso_queue_push_welcome();


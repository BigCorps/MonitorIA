-- Read-only routing authority. Never grants VIP features or changes a session.
CREATE OR REPLACE FUNCTION public.current_dashboard_context(p_receipt uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE uid uuid:=auth.uid(); sid uuid; org uuid; memberships integer;
BEGIN
 IF uid IS NULL OR NOT public.current_session_meets_mfa_policy() THEN
   RAISE EXCEPTION 'authentication_required';
 END IF;
 sid:=nullif(auth.jwt()->>'session_id','')::uuid;
 IF sid IS NULL OR NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=uid
   AND (s.not_after IS NULL OR s.not_after>clock_timestamp())) THEN RAISE EXCEPTION 'authentication_required'; END IF;
 IF p_receipt IS NOT NULL THEN
   SELECT d.organization_id INTO org FROM public.aviso_dispatches d
   JOIN public.organization_members m ON m.organization_id=d.organization_id AND m.user_id=uid
   WHERE d.evidence_receipt_id=p_receipt AND d.recipient_user_id=uid AND d.status IN ('accepted','delivered');
   -- Unknown/foreign evidence must not reveal its organization or plan.
   IF org IS NULL THEN RETURN jsonb_build_object('organizationId',NULL,'variant',NULL,'selectionRequired',false); END IF;
 ELSE
   SELECT count(*) INTO memberships FROM public.organization_members WHERE user_id=uid;
   IF memberships=1 THEN
     SELECT organization_id INTO org FROM public.organization_members WHERE user_id=uid;
   ELSIF memberships>1 THEN
     SELECT c.organization_id INTO org FROM private.aviso_active_context c
     JOIN public.organization_members m ON m.organization_id=c.organization_id AND m.user_id=uid
     WHERE c.session_id=sid AND c.user_id=uid;
   END IF;
 END IF;
 RETURN jsonb_build_object('organizationId',org,'variant',CASE WHEN org IS NULL THEN NULL
   WHEN EXISTS(SELECT 1 FROM public.vip_projects p WHERE p.organization_id=org AND p.status<>'cancelled') THEN 'vip' ELSE 'standard' END,
   'selectionRequired',org IS NULL AND coalesce(memberships,0)>1);
END $$;
REVOKE ALL ON FUNCTION public.current_dashboard_context(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.current_dashboard_context(uuid) TO authenticated;

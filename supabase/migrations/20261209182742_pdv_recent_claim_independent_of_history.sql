-- Official branches poll their recent lane even when the historical watermark is current.
-- Preserve the existing scope, locks, backoff, leases and checkpoint commit function.
CREATE OR REPLACE FUNCTION public.pdv_legal_claim_recent_batch(
  p_organization_id uuid,p_branch_code text,p_lease_seconds integer DEFAULT 90)
RETURNS TABLE(out_batch_id uuid,out_lease_token uuid,out_window_from timestamptz,out_window_to timestamptz,out_attempt_count integer)
LANGUAGE plpgsql SET search_path TO '' AS $function$
DECLARE
  cp record;
  previous record;
  now_at timestamptz;
  from_at timestamptz;
  to_at timestamptz;
  new_id uuid;
BEGIN
  IF p_organization_id IS NULL OR p_branch_code IS NULL
    OR length(p_branch_code) NOT BETWEEN 1 AND 30 OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN RETURN; END IF;
  SELECT c.status,c.activation_started_at INTO cp
    FROM public.pdv_legal_sync_checkpoints c
   WHERE c.organization_id=p_organization_id AND c.branch_code=p_branch_code FOR UPDATE;
  IF NOT FOUND OR cp.status IS DISTINCT FROM 'enabled' OR cp.activation_started_at IS NULL
     OR NOT EXISTS(SELECT 1 FROM public.pdv_legal_connections c
       WHERE c.organization_id=p_organization_id AND c.status='paused')
     OR NOT EXISTS(SELECT 1 FROM public.pdv_legal_read_budgets b
       WHERE b.organization_id=p_organization_id AND b.enabled=true) THEN RETURN; END IF;
  now_at:=clock_timestamp();
  -- Mutual exclusion across both lanes, preserving fencing and the shared rate budget.
  IF EXISTS(SELECT 1 FROM public.pdv_legal_sync_batches b
     WHERE b.organization_id=p_organization_id AND b.branch_code=p_branch_code
       AND b.state='leased' AND b.leased_until>now_at) THEN RETURN; END IF;
  SELECT b.state,b.created_at,b.retry_after,b.failure_code INTO previous
    FROM public.pdv_legal_sync_batches b
   WHERE b.organization_id=p_organization_id AND b.branch_code=p_branch_code AND b.sync_lane='recent'
   ORDER BY b.created_at DESC,b.id DESC LIMIT 1;
  IF FOUND AND previous.state<>'committed' AND
    (previous.retry_after>now_at OR previous.created_at>now_at-
      CASE WHEN previous.failure_code IN ('token_expired','invalid_payload','manual_review')
           THEN interval '30 minutes' ELSE interval '5 minutes' END) THEN RETURN; END IF;
  to_at:=date_trunc('minute',now_at)-interval '1 minute';
  from_at:=greatest(cp.activation_started_at,to_at-interval '6 minutes');
  IF to_at<=from_at THEN RETURN; END IF;
  -- Old recent attempts are audit records, not the contiguous recovery cursor.
  UPDATE public.pdv_legal_sync_batches b SET state='exhausted',
    lease_token=NULL,leased_until=NULL,failure_code=coalesce(b.failure_code,'manual_review')
   WHERE b.organization_id=p_organization_id AND b.branch_code=p_branch_code
     AND b.sync_lane='recent' AND b.state IN ('prepared','retry_wait','leased');
  INSERT INTO public.pdv_legal_sync_batches(organization_id,branch_code,window_from,window_to,sync_lane,state,lease_token,leased_until,attempt_count)
    VALUES(p_organization_id,p_branch_code,from_at,to_at,'recent','leased',gen_random_uuid(),
      now_at+p_lease_seconds*interval '1 second',1)
    ON CONFLICT (organization_id,branch_code,window_from,window_to) DO NOTHING
    RETURNING id INTO new_id;
  IF new_id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT b.id,b.lease_token,b.window_from,b.window_to,b.attempt_count
    FROM public.pdv_legal_sync_batches b WHERE b.id=new_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.pdv_legal_claim_recent_batch(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_legal_claim_recent_batch(uuid,text,integer) TO service_role;
COMMIT;

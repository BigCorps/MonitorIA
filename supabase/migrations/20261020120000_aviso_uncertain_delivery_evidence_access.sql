-- Evidence access for dispatched paid Avisos with uncertain provider acknowledgement.
-- Read-only access ONLY: never changes dispatch status, reserved credits, retries or a provider receipt.
-- The existing recipient, membership, MFA, live-session, retention and RLS gates remain unchanged.
-- The new predicate is deliberately limited to a started paid send with an UNKNOWN outcome.
do $patch$
declare
  canonical text := pg_get_functiondef('public.current_dashboard_context(uuid)'::regprocedure);
  receipt text := pg_get_functiondef('public.aviso_evidence_receipt(uuid,uuid)'::regprocedure);
  canonical_target text := $search$d.status IN ('accepted','delivered')$search$;
  receipt_target text := $search$status in ('accepted','delivered')$search$;
  -- In dashboard context, d is the SQL table alias.
  canonical_extra text := $replacement$(d.status in ('accepted','delivered')
    or (d.status='manual_review' and d.channel in ('sms','whatsapp')
      and exists (
        select 1 from private.aviso_outbox q
        where q.dispatch_id=d.id and q.outcome='unknown'
          and q.send_started_at is not null
      )))$replacement$;
  -- Evidence RPC declares d as a PL/pgSQL row variable, not as a SQL alias.
  -- Qualify the source table to avoid reading the as-yet-unassigned variable.
  receipt_extra text := $replacement$(status in ('accepted','delivered')
    or (status='manual_review' and channel in ('sms','whatsapp')
      and exists (
        select 1 from private.aviso_outbox q
        where q.dispatch_id=public.aviso_dispatches.id and q.outcome='unknown'
          and q.send_started_at is not null
      )))$replacement$;
begin
  if (length(canonical)-length(replace(canonical,canonical_target,'')))/length(canonical_target)<>1
    or (length(receipt)-length(replace(receipt,receipt_target,'')))/length(receipt_target)<>1
  then raise exception 'aviso_evidence_readonly_predicate_mismatch'; end if;
  execute replace(canonical,canonical_target,canonical_extra);
  execute replace(receipt,receipt_target,receipt_extra);
end;
$patch$;

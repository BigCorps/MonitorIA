-- Fail open to the previously authorized visual flow after a bounded joint wait.
CREATE OR REPLACE FUNCTION public.pdv_legacy_multipart_live_v1(p_org uuid, p_clip uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select exists(
 select 1 from public.pdv_sale_clips c
 join public.agent_pdv_modules m on m.id=c.local_module_id and m.organization_id=c.organization_id and m.agent_id=c.agent_id and m.enabled and not m.paused and m.provider='syndata'
 join public.agent_pdv_receipts r on r.module_id=m.id and r.terminal_id=c.terminal_id and r.sale_id=c.sale_id
 join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=c.terminal_id and t.camera_id=c.camera_id and t.zone_id=c.zone_id
 join public.billing_accounts b on b.organization_id=c.organization_id
 join public.pdv_temporal_gates g on g.organization_id=c.organization_id and g.enabled
 -- Only defer when the exact current receipt/manifest has a valid result or a
 -- bounded active reservation. A technical failure or quota exhaustion releases
 -- the original per-clip worker; an incomplete manifest cannot block it forever.
 left join lateral (
  select a.id,a.created_at,f.id result_id,f.metadata->'outcome'->'final'->>'state' final_state
  from public.audit_logs a
  left join lateral(select z.id,z.metadata from public.audit_logs z where z.organization_id=p_org and z.action='pdv_legacy_multipart_result_v1' and z.entity_id=a.entity_id and z.actor_user_id is null and z.metadata->>'permit'=a.id::text and z.metadata->'revision'=a.metadata->'revision' and z.metadata->'clips'=a.metadata->'clips' order by z.id desc limit 1) f on true
  where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_type='pdv_sale' and a.actor_user_id is null
  and a.entity_id=jsonb_build_array(r.module_id,r.terminal_id,r.sale_id)::text
  and a.metadata->'revision'=to_jsonb(r.revision)
  and a.metadata->'clips'=public.pdv_legacy_multipart_source_v1(p_org,r.module_id,r.terminal_id,r.sale_id)->'clips'
  order by a.id desc limit 1
 ) j on true
 where c.organization_id=p_org and c.id=p_clip and c.part_count between 2 and 8
 and (j.final_state in ('compatible','difference','unverified')
  or (j.id is not null and j.result_id is null and j.created_at>now()-interval '6 minutes')
  or (j.id is null and r.sale_received_at>now()-interval '10 minutes'
   and (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.created_at>now()-interval '24 hours')<30))
 and m.activated_at is not null and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
 and b.metadata->'pdvLegacyMultipartReview'->>'version'='1'
 and b.metadata->'pdvLegacyMultipartReview'->>'enabled'='true' and b.metadata->'pdvLegacyMultipartReview'->>'moduleId'=m.id::text and b.metadata->'pdvLegacyMultipartReview'->>'cameraId'=c.camera_id::text
 and b.metadata->'pdvCountingProfile'->>'enabled'='true' and b.metadata->'pdvCountingProfile'->>'mode'='continuous_passage_v1' and b.metadata->'pdvCountingProfile'->>'moduleId'=m.id::text and b.metadata->'pdvCountingProfile'->>'cameraId'=c.camera_id::text
 and r.sale_received_at>=case when b.metadata->>'pdvLegacyMultipartLiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (b.metadata->>'pdvLegacyMultipartLiveFrom')::timestamptz end
 and (not (b.metadata ? 'pdvLegacyMultipartCanarySales') or b.metadata->'pdvLegacyMultipartCanarySales' ? r.sale_id)
 and r.sale_received_at>=case when b.metadata->'pdvLegacyMultipartReview'->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (b.metadata->'pdvLegacyMultipartReview'->>'effectiveFrom')::timestamptz end
 and r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
 and case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric between 1 and 100 else false end
 and jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array'
 and jsonb_array_length(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) between 1 and 100
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN' or i->>'cancelledQuantity' is distinct from '0.000')
 )
$function$;
revoke all on function public.pdv_legacy_multipart_live_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_legacy_multipart_live_v1(uuid,uuid) to service_role;

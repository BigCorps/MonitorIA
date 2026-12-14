-- Separate historical preservation from live-only admission.
CREATE OR REPLACE FUNCTION public.pdv_legacy_multipart_source_v1(p_org uuid, p_module uuid, p_terminal text, p_sale text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select jsonb_build_object('key',jsonb_build_array(r.module_id,r.terminal_id,r.sale_id)::text,'saleId',r.sale_id,'terminalId',r.terminal_id,'branchCode',m.branch_code,'revision',r.revision,'clips',x.clips)
 from public.agent_pdv_receipts r
 join public.agent_pdv_modules m on m.id=r.module_id and m.organization_id=p_org and m.enabled and not m.paused and m.provider='syndata' and m.activated_at is not null
 join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
 join public.billing_accounts b on b.organization_id=p_org
 join public.pdv_temporal_gates g on g.organization_id=p_org and g.enabled
 join lateral (
 select jsonb_agg(jsonb_build_object('id',c.id,'hash',c.content_sha256,'part',c.part_index,'zoneId',c.zone_id,'analysisZoneId',c.analysis_zone_id) order by c.part_index) clips
 from public.pdv_sale_clips c
 where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=p_terminal and c.sale_id=p_sale
 having count(*) between 2 and 8 and min(c.part_count)=count(*) and max(c.part_count)=count(*) and count(distinct c.part_index)=count(*) and min(c.part_index)=0 and max(c.part_index)=count(*)-1
 and count(distinct c.analysis_zone_id)=1 and count(distinct c.content_sha256)=count(*)
 and bool_and(coalesce(c.camera_id=t.camera_id and c.zone_id=t.zone_id and c.agent_id=m.agent_id and c.branch_code=m.branch_code and c.status='ready' and c.expires_at>now() and c.analysis_zone_id is not null and c.content_sha256 ~ '^[a-f0-9]{64}$' and c.byte_size between 10000 and 104857600 and c.actual_duration_seconds>0 and c.requested_end_at>c.requested_start_at,false))
 ) x on true
 where r.module_id=p_module and r.terminal_id=p_terminal and r.sale_id=p_sale
 and b.metadata->'pdvLegacyMultipartReview'->>'enabled'='true' and b.metadata->'pdvLegacyMultipartReview'->>'version'='1'
 and b.metadata->'pdvLegacyMultipartReview'->>'moduleId'=p_module::text and b.metadata->'pdvLegacyMultipartReview'->>'cameraId'=t.camera_id::text
 and (not (b.metadata ? 'pdvLegacyMultipartCanarySales') or (jsonb_typeof(b.metadata->'pdvLegacyMultipartCanarySales')='array' and (b.metadata->'pdvLegacyMultipartCanarySales') ? r.sale_id))
 -- An explicit historical allowlist preserves completed diagnostics without
 -- reopening the old queue. All other receipts must be from the live cutover.
 and (not (b.metadata ? 'pdvLegacyMultipartHistoricalSales') or
  (jsonb_typeof(b.metadata->'pdvLegacyMultipartHistoricalSales')='array' and
   ((b.metadata->'pdvLegacyMultipartHistoricalSales') ? r.sale_id or
    r.sale_received_at>=case when b.metadata->>'pdvLegacyMultipartLiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (b.metadata->>'pdvLegacyMultipartLiveFrom')::timestamptz end)))
 and r.sale_received_at>=case when b.metadata->'pdvLegacyMultipartReview'->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (b.metadata->'pdvLegacyMultipartReview'->>'effectiveFrom')::timestamptz end
 and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
 and b.metadata->'pdvCountingProfile'->>'enabled'='true' and b.metadata->'pdvCountingProfile'->>'mode'='continuous_passage_v1'
 and b.metadata->'pdvCountingProfile'->>'moduleId'=p_module::text and b.metadata->'pdvCountingProfile'->>'cameraId'=t.camera_id::text
 and r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
 and case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric between 1 and 100 else false end
 and jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array'
 and jsonb_array_length(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) between 1 and 100
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN' or i->>'cancelledQuantity' is distinct from '0.000')
$function$;
revoke all on function public.pdv_legacy_multipart_source_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.pdv_legacy_multipart_source_v1(uuid,uuid,text,text) to service_role;

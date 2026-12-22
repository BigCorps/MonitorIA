CREATE OR REPLACE FUNCTION public.pdv_local_visual_resolution_v1(p_org uuid, p_module uuid, p_terminal text, p_sale text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with receipt as materialized (
 select r.*,m.branch_code,t.camera_id,t.zone_id,
 case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric else null end as units,
 coalesce(r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN'),false) ordinary,
 private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyContextualReview' config
 from public.agent_pdv_receipts r join public.agent_pdv_modules m on m.id=r.module_id and m.organization_id=p_org and m.enabled
 join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
 left join public.billing_accounts b on b.organization_id=p_org
 where r.module_id=p_module and r.terminal_id=p_terminal and r.sale_id=p_sale
 ), evidence as materialized (
 select r.units,r.ordinary,r.revision,r.receipt,r.config,r.sale_received_at,r.camera_id,
 count(*) n,
 case when count(*)=1 then max(c.analysis_probable_items) filter(where c.analysis_probable_items between 1 and 100) end first_count,
 max(c.analysis_counter_visible_items) filter(where c.analysis_counter_visible_items between 1 and 100) snapshot_count,
 max(v.visible_items) filter(where v.state='done' and v.published_at is not null and v.visible_items between 1 and 100) second_count,
 coalesce(bool_or(v.state='done' and v.published_at is not null and v.visible_items=r.units),false) second_match,
 (count(*)<>1 or bool_or(c.analysis_count_limited is distinct from false) or count(*) filter(where c.analysis_counter_visible_items between 1 and 100)>0) limited,
 bool_and(coalesce(v.finished_at is not null and v.state in ('done','inconclusive') and v.source_digest=s.digest and s.state='done' and s.expires_at>now()+interval '3 minutes' and c.expires_at>now()+interval '3 minutes' and c.visual_submitted,false)) third_ready,
 jsonb_agg(jsonb_build_object('id',c.id,'hash',c.content_sha256,'part',c.part_index,'zoneId',c.zone_id) order by c.part_index) clips
 from receipt r join public.pdv_sale_clips c on c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=p_terminal and c.sale_id=p_sale and c.branch_code=r.branch_code and c.camera_id=r.camera_id and c.zone_id=r.zone_id
 left join public.pdv_counter_review_runs v on v.clip_id=c.id and v.organization_id=p_org and not v.is_test and v.source_video_sha256=c.content_sha256
 left join public.pdv_temporal_sessions s on s.organization_id=p_org and s.session_id=c.id and s.camera_id=c.camera_id
 group by r.units,r.ordinary,r.revision,r.receipt,r.config,r.sale_received_at,r.camera_id
 having count(*) between 1 and 8 and min(c.part_count)=count(*) and max(c.part_count)=count(*) and count(distinct c.part_index)=count(*) and min(c.part_index)=0 and max(c.part_index)=count(*)-1
 and bool_and(c.status='ready' and c.analysis_state='analyzed' and c.expires_at>now())
 ), resolved as materialized (
 select e.*, case when e.ordinary and e.units between 1 and 100 then
 case when e.first_count=e.units then 1 when e.snapshot_count=e.units or e.second_match then 2 else null end end early_stage,
 case when e.ordinary and a.metadata->>'revision'=e.revision::text and a.metadata->>'reason' is distinct from 'scope_or_receipt_changed'
 and jsonb_typeof(a.metadata->'clips')='array' and
 (select jsonb_agg(x-'digest' order by (x->>'part')::int) from jsonb_array_elements(a.metadata->'clips') x)=e.clips
 then case when jsonb_typeof(a.metadata->'count')='number' and (a.metadata->>'count') ~ '^[0-9]{1,3}$' and (a.metadata->>'count')::int between 1 and 100 then (a.metadata->>'count')::int
 when jsonb_typeof(a.metadata->'observed')='number' and (a.metadata->>'observed') ~ '^[0-9]{1,3}$' and (a.metadata->>'observed')::int between 1 and 100 then (a.metadata->>'observed')::int end end third_count,
 a.id result_id, claim.created_at claim_at
 from evidence e
 left join lateral(select id,metadata,created_at from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_contextual_claim_v1' and a.entity_type='pdv_sale' and a.entity_id=jsonb_build_array(p_module,p_terminal,p_sale)::text and a.actor_user_id is null order by id limit 1) claim on true
 left join lateral(select id,metadata from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_contextual_result_v1' and a.entity_type='pdv_sale' and a.entity_id=jsonb_build_array(p_module,p_terminal,p_sale)::text and a.actor_user_id is null and a.metadata->>'permit'=claim.id::text order by id limit 1) a on true
 )
 , legacy as materialized ( select jsonb_build_object('possibleItems',case when early_stage is not null then units else coalesce(third_count,second_count,first_count,snapshot_count) end,
 'limited',coalesce(limited,true),'stage',coalesce(early_stage,case when third_count is not null then 3 end),'matched',coalesce(early_stage is not null or (ordinary and third_count=units),false),
 'thirdPending',coalesce(early_stage is null and ordinary and units between 1 and 100 and n<=4 and third_ready and result_id is null
 and (claim_at is null or claim_at>now()-interval '3 minutes') and config->>'enabled'='true' and config->>'moduleId'=p_module::text and config->>'cameraId'=camera_id::text
 and sale_received_at>=case when config->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (config->>'effectiveFrom')::timestamptz end and (sale_received_at>=now()-interval '24 hours' or (p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and p_module='a9d33d7c-c98c-4199-8de0-3db8fee7caf8'::uuid and p_terminal='2'
 and now()<'2026-12-23 01:20Z' and exists(
 select 1 from public.pdv_sale_clips recovered join public.audit_logs recovery
 on recovery.organization_id=recovered.organization_id and recovery.entity_type='pdv_sale_clip' and recovery.entity_id=recovered.id::text
 and recovery.action='syndata_u2_review_recovery_20261222' and recovery.actor_user_id is null
 where recovered.organization_id=p_org and recovered.local_module_id=p_module and recovered.sale_id=p_sale
 and recovered.terminal_id='2' and recovered.camera_id='146e60d1-edee-4d7b-8cf0-8943969977b6'::uuid and recovered.part_count=1
 and recovered.agent_id='366c6849-2646-450a-9f22-4c43afc157ba'::uuid and recovered.zone_id='7301abfd-2c26-43c1-bbe5-c4327a6463e2'::uuid
 and recovered.expires_at>now()+interval '3 minutes')))
 and jsonb_typeof(receipt->'fiscalDetails'->'items')='array',false))
 from resolved), verdicts as materialized (select (select * from legacy) old,public.pdv_legacy_multipart_resolution_v1(p_org,p_module,p_terminal,p_sale) joint)
 select case when joint->'joint' is not null then joint
 when coalesce((old->>'matched')::boolean,false) or (old->>'stage'='3' and old->>'possibleItems' is not null) then old
 when joint is not null and old->>'possibleItems' is not null and not exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=p_terminal and c.sale_id=p_sale and public.pdv_legacy_multipart_live_v1(p_org,c.id)) then old
 else coalesce(joint,old) end
 from verdicts;
$function$
;
CREATE OR REPLACE FUNCTION public.claim_legacy_pdv_contextual_review_v1(p_org uuid, p_module uuid, p_camera uuid, p_from text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare chosen record; permit bigint;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('legacy-pdv-context-v1:'||p_org::text,0)) then return null; end if;
 if not exists(select 1 from public.billing_accounts b
 where b.organization_id=p_org
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyContextualReview'->>'enabled'='true'
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyContextualReview'->>'version'='1'
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyContextualReview'->>'moduleId'=p_module::text
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyContextualReview'->>'cameraId'=p_camera::text
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyContextualReview'->>'effectiveFrom'=p_from
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvCountingProfile'->>'enabled'='true'
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvCountingProfile'->>'mode'='continuous_passage_v1'
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvCountingProfile'->>'moduleId'=p_module::text
 and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvCountingProfile'->>'cameraId'=p_camera::text) then return null; end if;
 -- Do not accumulate concurrent expensive reviews for the same organization.
 if exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action in ('pdv_legacy_contextual_claim_v1','pdv_legacy_multipart_claim_v1') and a.created_at>now()-interval '6 minutes'
 and not exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.action in ('pdv_legacy_contextual_result_v1','pdv_legacy_multipart_result_v1') and f.entity_id=a.entity_id and f.metadata->>'permit'=a.id::text)) then return null; end if;
 with eligible as materialized (
 select r.module_id,r.sale_received_at,r.sale_id,r.terminal_id,r.revision,m.branch_code,r.receipt,
 jsonb_build_array(r.module_id,r.terminal_id,r.sale_id)::text as sale_key,
 x.clips
 from public.agent_pdv_receipts r
 join public.agent_pdv_modules m on m.id=r.module_id and m.organization_id=p_org and m.enabled and not m.paused and m.activated_at is not null
 join public.agent_pdv_terminals b on b.module_id=m.id and b.terminal_id=r.terminal_id and b.camera_id=p_camera
 join lateral (
 select jsonb_agg(jsonb_build_object('id',c.id,'hash',c.content_sha256,'digest',t.digest,'part',c.part_index,'zoneId',c.zone_id) order by c.part_index) clips
 from public.pdv_sale_clips c
 left join public.pdv_temporal_sessions t on t.organization_id=p_org and t.session_id=c.id and t.camera_id=c.camera_id
 left join public.pdv_counter_review_runs v on v.organization_id=p_org and v.clip_id=c.id and not v.is_test
 where c.organization_id=p_org and c.local_module_id=r.module_id and c.sale_id=r.sale_id and c.terminal_id=r.terminal_id and c.branch_code=m.branch_code and c.camera_id=p_camera and c.zone_id=b.zone_id
 having count(*) between 1 and 4 and min(c.part_count)=count(*) and max(c.part_count)=count(*) and count(distinct c.part_index)=count(*) and min(c.part_index)=0 and max(c.part_index)=count(*)-1
 and bool_and(coalesce(c.status='ready' and c.analysis_state='analyzed' and c.visual_submitted and c.expires_at>now()+interval '3 minutes'
 and c.content_sha256 ~ '^[a-f0-9]{64}$' and t.state='done' and t.expires_at>now()+interval '3 minutes'
 and v.state in ('done','inconclusive') and v.finished_at is not null and v.source_video_sha256=c.content_sha256 and v.source_digest=t.digest,false))
 and (count(*)>1 or max(c.analysis_probable_items) is distinct from case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric else null end
 or max(v.visible_items) filter(where v.state='done' and v.published_at is not null) is distinct from case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric else null end)
 ) x on true
 where r.module_id=p_module and r.sale_received_at>=p_from::timestamptz and (r.sale_received_at>=now()-interval '24 hours' or (p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and p_module='a9d33d7c-c98c-4199-8de0-3db8fee7caf8'::uuid and r.terminal_id='2'
 and now()<'2026-12-23 01:20Z' and exists(
 select 1 from public.pdv_sale_clips recovered join public.audit_logs recovery
 on recovery.organization_id=recovered.organization_id and recovery.entity_type='pdv_sale_clip' and recovery.entity_id=recovered.id::text
 and recovery.action='syndata_u2_review_recovery_20261222' and recovery.actor_user_id is null
 where recovered.organization_id=p_org and recovered.local_module_id=p_module and recovered.sale_id=r.sale_id
 and recovered.terminal_id='2' and recovered.camera_id='146e60d1-edee-4d7b-8cf0-8943969977b6'::uuid and recovered.part_count=1
 and recovered.agent_id='366c6849-2646-450a-9f22-4c43afc157ba'::uuid and recovered.zone_id='7301abfd-2c26-43c1-bbe5-c4327a6463e2'::uuid
 and recovered.expires_at>now()+interval '3 minutes')))
 and r.sale_received_at<=now() and r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false'
 and r.receipt->>'cancelledUnits'='0.000' and r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$'
 and case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric between 1 and 100 else false end
 and jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array'
 and jsonb_array_length(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) between 1 and 100
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN' or i->>'cancelledQuantity' is distinct from '0.000')
 and not exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_contextual_claim_v1' and a.entity_id=jsonb_build_array(r.module_id,r.terminal_id,r.sale_id)::text)

 ), verdicts as materialized (
 select r.*,public.pdv_local_visual_resolution_v1(p_org,r.module_id,r.terminal_id,r.sale_id) decision,
 public.pdv_legacy_multipart_source_v1(p_org,p_module,r.terminal_id,r.sale_id) joint_source
 from eligible r
 )
 select r.* into chosen from verdicts r
 where not coalesce((r.decision->>'matched')::boolean,false)
 and (r.joint_source is null or (r.decision->>'possibleItems' is not null and not exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=r.terminal_id and c.sale_id=r.sale_id and public.pdv_legacy_multipart_live_v1(p_org,c.id))))
 order by (r.sale_received_at>=now()-interval '24 hours') desc,r.sale_received_at,r.sale_id limit 1;
 if not found then return null; end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values(p_org,null,'pdv_legacy_contextual_claim_v1','pdv_sale',chosen.sale_key,jsonb_build_object('revision',chosen.revision,'clips',chosen.clips,'scope','individual_checkout','mode','diagnostic'))
 returning id into permit;
 return jsonb_build_object('key',chosen.sale_key,'permit',permit::text,'saleId',chosen.sale_id,'terminalId',chosen.terminal_id,'branchCode',chosen.branch_code,'revision',chosen.revision,'clips',chosen.clips);
end $function$
;

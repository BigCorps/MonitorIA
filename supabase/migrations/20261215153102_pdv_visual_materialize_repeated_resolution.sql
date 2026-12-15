-- Avoid repeated evaluations of stable, expensive fiscal functions. No eligibility or verdict changes.
set lock_timeout='2s';
CREATE OR REPLACE FUNCTION public.pdv_legacy_multipart_resolution_v1(p_org uuid, p_module uuid, p_terminal text, p_sale text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with source as materialized (select public.pdv_legacy_multipart_source_v1(p_org,p_module,p_terminal,p_sale) j), resolved as materialized (
 select s.j,c.id,c.created_at,a.metadata->'outcome' as outcome,a.id result_id, (select r.sale_received_at from public.agent_pdv_receipts r where r.module_id=p_module and r.terminal_id=p_terminal and r.sale_id=p_sale) sold_at
 from source s
 left join lateral(select id,created_at from public.audit_logs c where c.organization_id=p_org and c.actor_user_id is null and c.action='pdv_legacy_multipart_claim_v1' and c.entity_type='pdv_sale' and c.entity_id=s.j->>'key' and c.metadata->'revision'=s.j->'revision' and c.metadata->'clips'=s.j->'clips' order by id desc limit 1)c on true
 left join lateral(select id,metadata from public.audit_logs a where a.organization_id=p_org and a.actor_user_id is null and a.action='pdv_legacy_multipart_result_v1' and a.entity_type='pdv_sale' and a.entity_id=s.j->>'key' and a.metadata->>'permit'=c.id::text and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips' order by id desc limit 1)a on true
 where s.j is not null)
 select case when outcome->'final'->>'state' in ('compatible','difference','unverified') then
 jsonb_build_object('possibleItems',case when outcome->'final'->>'state' in ('compatible','difference') and outcome->'final'->>'found' ~ '^[1-9][0-9]?$|^100$' then (outcome->'final'->>'found')::int end,
 'limited',outcome->'final'->>'state'='unverified','stage',(outcome->>'stage')::int,'matched',outcome->'final'->>'state'='compatible','thirdPending',false,'joint',outcome)
 else jsonb_build_object('possibleItems',null,'limited',true,'stage',null,'matched',false,'thirdPending',(id is null and sold_at>now()-interval '10 minutes' and (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.created_at>now()-interval '24 hours')<30) or (id is not null and result_id is null and created_at>now()-interval '6 minutes'),'jointFailed',(id is null and (sold_at<=now()-interval '10 minutes' or (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.created_at>now()-interval '24 hours')>=30)) or (id is not null and (result_id is not null or created_at<=now()-interval '6 minutes'))) end
 from resolved
$function$;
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
 b.metadata->'pdvLegacyContextualReview' config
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
 and sale_received_at>=case when config->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (config->>'effectiveFrom')::timestamptz end and sale_received_at>=now()-interval '24 hours'
 and jsonb_typeof(receipt->'fiscalDetails'->'items')='array',false))
 from resolved), verdicts as materialized (select (select * from legacy) old,public.pdv_legacy_multipart_resolution_v1(p_org,p_module,p_terminal,p_sale) joint)
 select case when joint->'joint' is not null then joint
 when coalesce((old->>'matched')::boolean,false) or (old->>'stage'='3' and old->>'possibleItems' is not null) then old
 when joint is not null and old->>'possibleItems' is not null and not exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=p_terminal and c.sale_id=p_sale and public.pdv_legacy_multipart_live_v1(p_org,c.id)) then old
 else coalesce(joint,old) end
 from verdicts;
$function$;
CREATE OR REPLACE FUNCTION public.claim_legacy_pdv_multipart_v1(p_org uuid, p_module uuid, p_camera uuid, p_from text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare chosen jsonb; permit bigint;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('legacy-pdv-context-v1:'||p_org::text,0)) then return null;end if;
 if not exists(select 1 from public.billing_accounts b where b.organization_id=p_org and b.metadata->'pdvLegacyMultipartReview'->>'enabled'='true' and b.metadata->'pdvLegacyMultipartReview'->>'moduleId'=p_module::text and b.metadata->'pdvLegacyMultipartReview'->>'cameraId'=p_camera::text and b.metadata->'pdvLegacyMultipartReview'->>'effectiveFrom'=p_from) then return null;end if;
 if exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action in ('pdv_legacy_multipart_claim_v1','pdv_legacy_contextual_claim_v1') and a.created_at>now()-interval '6 minutes'
 and not exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.entity_id=a.entity_id and f.metadata->>'permit'=a.id::text and f.action in ('pdv_legacy_multipart_result_v1','pdv_legacy_contextual_result_v1'))) then return null;end if;
 if (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.created_at>now()-interval '24 hours')>=30 then return null;end if;
 -- Restrict candidate scan before evaluating the expensive source and verdict RPCs.
 with candidates as materialized (
 select r.* from public.agent_pdv_receipts r
 join public.billing_accounts b on b.organization_id=p_org
 where r.module_id=p_module and r.sale_received_at>=p_from::timestamptz
 and (not (b.metadata ? 'pdvLegacyMultipartHistoricalSales') or
   (b.metadata->'pdvLegacyMultipartHistoricalSales') ? r.sale_id or
   r.sale_received_at>=case when b.metadata->>'pdvLegacyMultipartLiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (b.metadata->>'pdvLegacyMultipartLiveFrom')::timestamptz end)
 and exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=r.terminal_id and c.sale_id=r.sale_id and c.part_count between 2 and 8 and c.status='ready' and c.expires_at>now())
 )
, sources as materialized (
 select r.module_id,r.terminal_id,r.sale_id,r.sale_received_at,public.pdv_legacy_multipart_source_v1(p_org,p_module,r.terminal_id,r.sale_id) j
 from candidates r join public.agent_pdv_terminals t on t.module_id=r.module_id and t.terminal_id=r.terminal_id and t.camera_id=p_camera
 ), eligible as materialized (
 select s.* from sources s where s.j is not null
 and (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=s.j->>'key' and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips')<2
 and not exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=s.j->>'key' and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips'
  and (a.created_at>now()-interval '6 minutes' or exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.action='pdv_legacy_multipart_result_v1' and f.entity_id=a.entity_id and f.metadata->>'permit'=a.id::text
 and not (
 f.metadata->'outcome'='null'::jsonb
 and f.metadata->>'reason' in ('joint_source_unavailable','joint_frame_sign_unavailable','joint_frame_missing','joint_video_unavailable','joint_session_unavailable','joint_manifest_unavailable')
 and (f.metadata->>'providerAttempts'='0' or (not(f.metadata ? 'providerAttempts') and f.metadata->'evidence'='[]'::jsonb and f.metadata->>'reason'='joint_source_unavailable'))
 ))))

 ), verdicts as materialized (
 select s.*,public.pdv_local_visual_resolution_v1(p_org,p_module,s.terminal_id,s.sale_id) d from eligible s
 )
 select v.j into chosen from verdicts v
 where not coalesce((v.d->>'matched')::boolean,false) and not(v.d->>'stage' is not distinct from '3' and v.d->>'possibleItems' is not null)
 and (v.d->>'possibleItems' is null or exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=v.terminal_id and c.sale_id=v.sale_id and public.pdv_legacy_multipart_live_v1(p_org,c.id)))
 order by v.sale_received_at desc,v.sale_id desc limit 1;
 if chosen is null then return null;end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata) values(p_org,null,'pdv_legacy_multipart_claim_v1','pdv_sale',chosen->>'key',jsonb_build_object('revision',chosen->'revision','clips',chosen->'clips')) returning id into permit;
 return chosen||jsonb_build_object('permit',permit::text);
end $function$;
revoke all on function public.pdv_legacy_multipart_resolution_v1(uuid,uuid,text,text),public.pdv_local_visual_resolution_v1(uuid,uuid,text,text),public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.pdv_legacy_multipart_resolution_v1(uuid,uuid,text,text),public.pdv_local_visual_resolution_v1(uuid,uuid,text,text),public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text) to service_role;
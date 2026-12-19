-- The existing organization profile remains authoritative for an installation
-- without an explicit module entry. A new entry is a complete policy, never
-- a merge with another camera's flags or historical receipt allowlists.
create or replace function private.pdv_module_policy(p_metadata jsonb,p_module uuid,p_camera uuid)
returns jsonb language sql immutable security invoker set search_path='' as $$
 select case
  when jsonb_typeof(p_metadata) is distinct from 'object' or p_module is null or p_camera is null then '{}'::jsonb
  when not(p_metadata ? 'pdvModuleProfiles') then p_metadata
  when jsonb_typeof(p_metadata->'pdvModuleProfiles') is distinct from 'object' then '{}'::jsonb
  when not((p_metadata->'pdvModuleProfiles') ? p_module::text) then p_metadata
  when jsonb_typeof(p_metadata->'pdvModuleProfiles'->p_module::text)='object'
    and p_metadata->'pdvModuleProfiles'->p_module::text->>'moduleId'=p_module::text
    and p_metadata->'pdvModuleProfiles'->p_module::text->>'cameraId'=p_camera::text
  then p_metadata->'pdvModuleProfiles'->p_module::text
  else '{}'::jsonb end
$$;
revoke all on function private.pdv_module_policy(jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function private.pdv_module_policy(jsonb,uuid,uuid) to service_role;

-- Enumerate actual active fiscal camera bindings (not arbitrary metadata IDs).
-- Keep one bounded selection per existing worker and rotate ordering over time
-- so a continually busy first installation cannot pin the global review cycle.
create or replace function public.pdv_scoped_review_candidates(p_kind text,p_limit integer default 10)
returns table(organization_id uuid,module_id uuid,camera_id uuid,profile jsonb,sampling jsonb)
language sql stable security invoker set search_path='' as $$
 select x.organization_id,x.module_id,x.camera_id,x.profile,x.sampling from (
 select distinct m.organization_id,m.id as module_id,t.camera_id,
    policy.value->p_kind as profile,policy.value->'pdvAdaptiveVideoSampling' as sampling
 from public.agent_pdv_modules m
 join (select distinct module_id,camera_id from public.agent_pdv_terminals) t on t.module_id=m.id
 join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
 join public.billing_accounts b on b.organization_id=m.organization_id
 join public.pdv_temporal_gates g on g.organization_id=m.organization_id and g.enabled
 cross join lateral (select private.pdv_module_policy(b.metadata,m.id,t.camera_id) value) policy
 where m.enabled and not m.paused and m.activated_at is not null
   and p_kind in ('pdvCountingProfile','pdvLegacyContextualReview','pdvLegacyMultipartReview')
   and policy.value->p_kind->'enabled'='true'::jsonb
   and (p_kind<>'pdvCountingProfile' or policy.value->p_kind->>'mode'='continuous_passage_v1')
   and policy.value->p_kind->>'moduleId'=m.id::text and policy.value->p_kind->>'cameraId'=t.camera_id::text
 ) x
 order by md5(x.module_id::text||':'||x.camera_id::text||':'||floor(extract(epoch from now())/60)::text),x.module_id,x.camera_id
 -- Recovery requests an eleventh sentinel to retain its existing fail-closed cap.
 limit least(case when p_kind='pdvCountingProfile' then 11 else 10 end,greatest(0,coalesce(p_limit,0)))
$$;
revoke all on function public.pdv_scoped_review_candidates(text,integer) from public,anon,authenticated;
grant execute on function public.pdv_scoped_review_candidates(text,integer) to service_role;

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
 where r.module_id=p_module and r.sale_received_at>=greatest(p_from::timestamptz,now()-interval '24 hours')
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
 order by r.sale_received_at,r.sale_id limit 1;
 if not found then return null; end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values(p_org,null,'pdv_legacy_contextual_claim_v1','pdv_sale',chosen.sale_key,jsonb_build_object('revision',chosen.revision,'clips',chosen.clips,'scope','individual_checkout','mode','diagnostic'))
 returning id into permit;
 return jsonb_build_object('key',chosen.sale_key,'permit',permit::text,'saleId',chosen.sale_id,'terminalId',chosen.terminal_id,'branchCode',chosen.branch_code,'revision',chosen.revision,'clips',chosen.clips);
end $function$;

CREATE OR REPLACE FUNCTION public.claim_legacy_pdv_multipart_v1(p_org uuid, p_module uuid, p_camera uuid, p_from text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare chosen jsonb; permit bigint;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('legacy-pdv-context-v1:'||p_org::text,0)) then return null;end if;
 if not exists(select 1 from public.billing_accounts b where b.organization_id=p_org and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyMultipartReview'->>'enabled'='true' and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyMultipartReview'->>'moduleId'=p_module::text and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyMultipartReview'->>'cameraId'=p_camera::text and private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyMultipartReview'->>'effectiveFrom'=p_from) then return null;end if;
 if exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action in ('pdv_legacy_multipart_claim_v1','pdv_legacy_contextual_claim_v1') and a.created_at>now()-interval '6 minutes'
 and not exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.entity_id=a.entity_id and f.metadata->>'permit'=a.id::text and f.action in ('pdv_legacy_multipart_result_v1','pdv_legacy_contextual_result_v1'))) then return null;end if;
 -- Restrict candidate scan before evaluating the expensive source and verdict RPCs.
 with candidates as materialized (
 select r.* from public.agent_pdv_receipts r
 join public.billing_accounts b on b.organization_id=p_org
 where r.module_id=p_module and r.sale_received_at>=p_from::timestamptz
 and (not (private.pdv_module_policy(b.metadata,p_module,p_camera) ? 'pdvLegacyMultipartHistoricalSales') or
   (private.pdv_module_policy(b.metadata,p_module,p_camera)->'pdvLegacyMultipartHistoricalSales') ? r.sale_id or
   r.sale_received_at>=case when private.pdv_module_policy(b.metadata,p_module,p_camera)->>'pdvLegacyMultipartLiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (private.pdv_module_policy(b.metadata,p_module,p_camera)->>'pdvLegacyMultipartLiveFrom')::timestamptz end)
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
 and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartReview'->>'version'='1'
 and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartReview'->>'enabled'='true' and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartReview'->>'moduleId'=m.id::text and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartReview'->>'cameraId'=c.camera_id::text
 and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvCountingProfile'->>'enabled'='true' and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvCountingProfile'->>'mode'='continuous_passage_v1' and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvCountingProfile'->>'moduleId'=m.id::text and private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvCountingProfile'->>'cameraId'=c.camera_id::text
 and r.sale_received_at>=case when private.pdv_module_policy(b.metadata,m.id,c.camera_id)->>'pdvLegacyMultipartLiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (private.pdv_module_policy(b.metadata,m.id,c.camera_id)->>'pdvLegacyMultipartLiveFrom')::timestamptz end
 and (not (private.pdv_module_policy(b.metadata,m.id,c.camera_id) ? 'pdvLegacyMultipartCanarySales') or private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartCanarySales' ? r.sale_id)
 and r.sale_received_at>=case when private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartReview'->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (private.pdv_module_policy(b.metadata,m.id,c.camera_id)->'pdvLegacyMultipartReview'->>'effectiveFrom')::timestamptz end
 and r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
 and case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric between 1 and 100 else false end
 and jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array'
 and jsonb_array_length(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) between 1 and 100
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN' or i->>'cancelledQuantity' is distinct from '0.000')
 )
$function$;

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
 and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartReview'->>'enabled'='true' and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartReview'->>'version'='1'
 and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartReview'->>'moduleId'=p_module::text and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartReview'->>'cameraId'=t.camera_id::text
 and (not (private.pdv_module_policy(b.metadata,p_module,t.camera_id) ? 'pdvLegacyMultipartCanarySales') or (jsonb_typeof(private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartCanarySales')='array' and (private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartCanarySales') ? r.sale_id))
 -- An explicit historical allowlist preserves completed diagnostics without
 -- reopening the old queue. All other receipts must be from the live cutover.
 and (not (private.pdv_module_policy(b.metadata,p_module,t.camera_id) ? 'pdvLegacyMultipartHistoricalSales') or
  (jsonb_typeof(private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartHistoricalSales')='array' and
   ((private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartHistoricalSales') ? r.sale_id or
    r.sale_received_at>=case when private.pdv_module_policy(b.metadata,p_module,t.camera_id)->>'pdvLegacyMultipartLiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (private.pdv_module_policy(b.metadata,p_module,t.camera_id)->>'pdvLegacyMultipartLiveFrom')::timestamptz end)))
 and r.sale_received_at>=case when private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartReview'->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvLegacyMultipartReview'->>'effectiveFrom')::timestamptz end
 and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
 and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvCountingProfile'->>'enabled'='true' and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvCountingProfile'->>'mode'='continuous_passage_v1'
 and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvCountingProfile'->>'moduleId'=p_module::text and private.pdv_module_policy(b.metadata,p_module,t.camera_id)->'pdvCountingProfile'->>'cameraId'=t.camera_id::text
 and r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
 and case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric between 1 and 100 else false end
 and jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array'
 and jsonb_array_length(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) between 1 and 100
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN' or i->>'cancelledQuantity' is distinct from '0.000')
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
 and sale_received_at>=case when config->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (config->>'effectiveFrom')::timestamptz end and sale_received_at>=now()-interval '24 hours'
 and jsonb_typeof(receipt->'fiscalDetails'->'items')='array',false))
 from resolved), verdicts as materialized (select (select * from legacy) old,public.pdv_legacy_multipart_resolution_v1(p_org,p_module,p_terminal,p_sale) joint)
 select case when joint->'joint' is not null then joint
 when coalesce((old->>'matched')::boolean,false) or (old->>'stage'='3' and old->>'possibleItems' is not null) then old
 when joint is not null and old->>'possibleItems' is not null and not exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=p_terminal and c.sale_id=p_sale and public.pdv_legacy_multipart_live_v1(p_org,c.id)) then old
 else coalesce(joint,old) end
 from verdicts;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_temporal_register(p_org uuid, p_session uuid, p_camera uuid, p_digest text, p_sequence jsonb, p_frames jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare existing text;
begin
 if p_org is null or p_session is null or p_camera is null or p_digest is null or p_digest !~ '^[a-f0-9]{64}$'
 or jsonb_typeof(p_sequence) is distinct from 'object' or jsonb_typeof(p_frames) is distinct from 'array' then return false;end if;
 if p_sequence->>'organizationId' is distinct from p_org::text or p_sequence->>'sessionId' is distinct from p_session::text or p_sequence->>'cameraId' is distinct from p_camera::text or jsonb_array_length(p_frames) not between 2 and 64 then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_sequence) k where k not in ('version','organizationId','cameraId','sessionId','zoneId','branchId','terminalId','startedAt','endedAt','clock','coverage','frames','localReceipt')) then return false;end if;
 if jsonb_typeof(p_sequence->'frames') is distinct from 'array' or jsonb_array_length(p_sequence->'frames')<>jsonb_array_length(p_frames) then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_frames) f where jsonb_typeof(f)<>'object' or f->>'sha256' is null or f->>'sha256' !~ '^[a-f0-9]{64}$'
 or f->>'evidenceId' is null or f->>'storagePath' is distinct from p_org::text||'/'||p_session::text||'/'||(f->>'evidenceId')||'/'||(f->>'sha256')||'.jpg') then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_frames) with ordinality f(v,n) join jsonb_array_elements(p_sequence->'frames') with ordinality r(v,n) using(n) where f.v->>'evidenceId' is distinct from r.v->>'evidenceId') then return false;end if;
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;
 if not exists(select 1 from public.pdv_temporal_upload_reservations r where r.organization_id=p_org and r.session_id=p_session and r.digest=p_digest and r.frames=p_frames and r.created_at>clock_timestamp()-interval '24 hours' and r.byte_size=(select sum((f->>'byteSize')::bigint) from jsonb_array_elements(p_frames) f)) then return false;end if;
 if p_sequence->>'version'='2' then
  if not exists(select 1 from public.pdv_sale_clips cl
   join public.agent_pdv_modules m on m.id=cl.local_module_id
   join public.agent_pdv_receipts r on r.module_id=m.id and r.sale_id=cl.sale_id and r.terminal_id=cl.terminal_id
   join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=cl.terminal_id and t.camera_id=cl.camera_id and t.zone_id=cl.zone_id
   join public.agent_cameras ac on ac.agent_id=cl.agent_id and ac.camera_id=cl.camera_id and ac.enabled
   join public.cameras c on c.id=cl.camera_id and c.organization_id=cl.organization_id and c.site_id=m.site_id
   where cl.organization_id=p_org and cl.id=p_session and cl.camera_id=p_camera
    and (
      (cl.status='claimed' and cl.lease_expires_at>clock_timestamp())
      or (
        cl.status='ready' and not cl.visual_submitted
        and cl.ready_at<=clock_timestamp()-interval '2 minutes'
        and cl.next_attempt_at>clock_timestamp()
        and cl.content_sha256 ~ '^[a-f0-9]{64}$' and cl.byte_size>0
        and exists(select 1 from public.billing_accounts ba
          where ba.organization_id=p_org
          and private.pdv_module_policy(ba.metadata,m.id,cl.camera_id)->'pdvCountingProfile'->>'mode'='continuous_passage_v1'
          and private.pdv_module_policy(ba.metadata,m.id,cl.camera_id)->'pdvCountingProfile'->>'enabled'='true'
          and private.pdv_module_policy(ba.metadata,m.id,cl.camera_id)->'pdvCountingProfile'->>'cameraId'=cl.camera_id::text
          and private.pdv_module_policy(ba.metadata,m.id,cl.camera_id)->'pdvCountingProfile'->>'moduleId'=m.id::text
          and (private.pdv_module_policy(ba.metadata,m.id,cl.camera_id)->'pdvCountingProfile'->>'effectiveFrom')::timestamptz<=cl.requested_start_at)
        and exists(select 1 from public.camera_entitlements e
          where e.organization_id=p_org and e.camera_id=cl.camera_id
          and e.monitoring_allowed and e.clip_enabled and e.plan_code='intensive')
        and exists(select 1 from storage.objects o where o.bucket_id='pdv-sale-clips'
          and o.name=p_org::text||'/'||cl.camera_id::text||'/'||cl.id::text||'.mp4'
          and (o.metadata->>'size')::bigint=cl.byte_size)
        and not exists(select 1 from jsonb_array_elements(p_frames) f
          where not exists(select 1 from storage.objects o where o.bucket_id='pdv-temporal-frames'
             and o.name=f->>'storagePath' and (o.metadata->>'size')::bigint=(f->>'byteSize')::bigint))
      )
    ) and cl.expires_at>clock_timestamp()
    and m.organization_id=p_org and m.agent_id=cl.agent_id and m.enabled and not m.paused and m.activated_at is not null
    and m.provider in ('syndata','onii') and p_sequence->'localReceipt'->>'provider'=m.provider
    and p_sequence->'localReceipt'->>'moduleId'=m.id::text and p_sequence->'localReceipt'->>'saleId'=cl.sale_id
    and p_sequence->>'branchId'=cl.branch_code and p_sequence->>'terminalId'=cl.terminal_id and p_sequence->>'zoneId'=cl.zone_id::text
    and (p_sequence->>'startedAt')::timestamptz=cl.requested_start_at and (p_sequence->>'endedAt')::timestamptz=cl.requested_end_at
    and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)) then return false;end if;
 elsif p_sequence->>'version'='1' and not (p_sequence ? 'localReceipt') then
 if not exists(select 1 from public.cameras c join public.pdv_legal_camera_bindings b on b.camera_id=c.id and b.organization_id=c.organization_id
  where c.id=p_camera and c.organization_id=p_org and b.status='draft' and b.branch_code=p_sequence->>'branchId' and b.terminal_id=p_sequence->>'terminalId' and b.zone_id::text=p_sequence->>'zoneId') then return false;end if;
 else return false; end if;
 select digest into existing from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;
 if found then return existing=p_digest;end if;
 update public.pdv_temporal_sessions set state='exhausted',lease_token=null,leased_until=null,updated_at=clock_timestamp() where organization_id=p_org and state in ('pending','leased') and expires_at<=clock_timestamp();
 if (select count(*) from public.pdv_temporal_sessions where organization_id=p_org and state in ('pending','leased'))>=100 then return false;end if;
 insert into public.pdv_temporal_sessions(organization_id,session_id,camera_id,digest,sequence,frames) values(p_org,p_session,p_camera,p_digest,p_sequence,p_frames);return true;
end $function$;

revoke all on function public.claim_legacy_pdv_contextual_review_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.claim_legacy_pdv_contextual_review_v1(uuid,uuid,uuid,text) to service_role;

revoke all on function public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text) to service_role;

revoke all on function public.pdv_legacy_multipart_live_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_legacy_multipart_live_v1(uuid,uuid) to service_role;

revoke all on function public.pdv_legacy_multipart_source_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.pdv_legacy_multipart_source_v1(uuid,uuid,text,text) to service_role;

revoke all on function public.pdv_local_visual_resolution_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.pdv_local_visual_resolution_v1(uuid,uuid,text,text) to service_role;

revoke all on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb) to service_role;

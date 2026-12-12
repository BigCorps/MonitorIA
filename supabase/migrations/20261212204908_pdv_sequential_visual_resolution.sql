CREATE OR REPLACE FUNCTION public.pdv_local_visual_resolution_v1(p_org uuid, p_module uuid, p_terminal text, p_sale text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with receipt as (
 select r.*,m.branch_code,t.camera_id,t.zone_id,
 case when r.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$' then (r.receipt->>'registeredUnits')::numeric else null end as units,
 coalesce(r.receipt->>'hasPaymentRecord'='true' and r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
 and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(r.receipt->'fiscalDetails'->'items')='array' then r.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN'),false) ordinary,
 b.metadata->'pdvLegacyContextualReview' config
 from public.agent_pdv_receipts r join public.agent_pdv_modules m on m.id=r.module_id and m.organization_id=p_org and m.enabled
 join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
 left join public.billing_accounts b on b.organization_id=p_org
 where r.module_id=p_module and r.terminal_id=p_terminal and r.sale_id=p_sale
 ), evidence as (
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
 ), resolved as (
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
 select jsonb_build_object('possibleItems',case when early_stage is not null then units else coalesce(third_count,second_count,first_count,snapshot_count) end,
 'limited',coalesce(limited,true),'stage',coalesce(early_stage,case when third_count is not null then 3 end),'matched',coalesce(early_stage is not null or (ordinary and third_count=units),false),
 'thirdPending',coalesce(early_stage is null and ordinary and units between 1 and 100 and n<=4 and third_ready and result_id is null
 and (claim_at is null or claim_at>now()-interval '3 minutes') and config->>'enabled'='true' and config->>'moduleId'=p_module::text and config->>'cameraId'=camera_id::text
 and sale_received_at>=case when config->>'effectiveFrom' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (config->>'effectiveFrom')::timestamptz end and sale_received_at>=now()-interval '24 hours'
 and jsonb_typeof(receipt->'fiscalDetails'->'items')='array',false))
 from resolved;
$function$;

CREATE OR REPLACE FUNCTION public.claim_pdv_counter_review(p_org uuid)
 RETURNS TABLE(clip_id uuid, is_test boolean, source_digest text, source_video_sha256 text, test_previous_zone_hash text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare ctl public.pdv_counter_review_controls%rowtype; chosen record;
begin
 select * into ctl from public.pdv_counter_review_controls c where c.organization_id=p_org for update;
 if not found or not exists(select 1 from public.pdv_temporal_gates g where g.organization_id=p_org and g.enabled) then return;end if;
 if exists(select 1 from public.pdv_counter_review_runs r where r.organization_id=p_org and r.state='running' and r.created_at>now()-interval '3 minutes') then return;end if;
 if (select count(*) from public.pdv_counter_review_runs r where r.organization_id=p_org and r.created_at>=now()-interval '24 hours')>=250 then return;end if;
 select c.id,c.content_sha256,t.digest,coalesce(c.id=ctl.test_clip_id,false) test into chosen
 from public.pdv_sale_clips c join public.pdv_temporal_sessions t on t.organization_id=c.organization_id and t.session_id=c.id and t.camera_id=c.camera_id
 where c.organization_id=p_org and c.status='ready' and c.analysis_state='analyzed' and c.visual_submitted
 and c.expires_at>now() and c.content_sha256 is not null and t.state='done' and t.expires_at>now()+interval '90 seconds'
 and not exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id)
 and (c.id=ctl.test_clip_id or (ctl.auto_enabled_at is not null and c.requested_start_at>=ctl.auto_enabled_at
   and ((ctl.verified_review_at is not null and not ctl.allow_inconclusive_canary)
     or exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=ctl.test_clip_id and r.organization_id=p_org
       and ((r.state='done' and r.published_at is not null) or
         (ctl.allow_inconclusive_canary and r.is_test and r.state='inconclusive' and r.reason='no_corroboration'
         and r.finished_at is not null and r.provider_usage->>'status'='known' and r.provider_usage->>'providerCalls'='1'))))))
 and (not ctl.allow_inconclusive_canary or exists(
   select 1 from public.pdv_sale_clips seed
   join public.agent_pdv_modules m on m.id=seed.local_module_id and m.organization_id=seed.organization_id and m.agent_id=seed.agent_id
   join public.agent_pdv_terminals b on b.module_id=m.id and b.terminal_id=c.terminal_id and b.camera_id=c.camera_id and b.zone_id=c.zone_id
   join public.agent_pdv_receipts receipt on receipt.module_id=m.id and receipt.sale_id=c.sale_id and receipt.terminal_id=c.terminal_id
   where seed.id=ctl.test_clip_id and seed.organization_id=p_org
   and c.local_module_id=seed.local_module_id and c.camera_id=seed.camera_id and c.agent_id=seed.agent_id
   and m.provider='syndata' and m.enabled and not m.paused
   and receipt.receipt->>'hasPaymentRecord'='true' and receipt.receipt->>'isReversed'='false'
 ))
 and (c.id=ctl.test_clip_id or c.local_module_id is null or not coalesce((public.pdv_local_visual_resolution_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id)->>'matched')::boolean,false))
 order by coalesce(c.id=ctl.test_clip_id,false) desc,c.requested_start_at asc limit 1;
 if not found then return;end if;
 return query insert into public.pdv_counter_review_runs as run(clip_id,organization_id,is_test,source_digest,source_video_sha256)
 values(chosen.id,p_org,chosen.test,chosen.digest,chosen.content_sha256)
 on conflict on constraint pdv_counter_review_runs_pkey do nothing
 returning run.clip_id,run.is_test,run.source_digest,run.source_video_sha256,ctl.test_previous_zone_hash;
end $function$;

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
 and b.metadata->'pdvLegacyContextualReview'->>'enabled'='true'
 and b.metadata->'pdvLegacyContextualReview'->>'version'='1'
 and b.metadata->'pdvLegacyContextualReview'->>'moduleId'=p_module::text
 and b.metadata->'pdvLegacyContextualReview'->>'cameraId'=p_camera::text
 and b.metadata->'pdvLegacyContextualReview'->>'effectiveFrom'=p_from
 and b.metadata->'pdvCountingProfile'->>'enabled'='true'
 and b.metadata->'pdvCountingProfile'->>'mode'='continuous_passage_v1'
 and b.metadata->'pdvCountingProfile'->>'moduleId'=p_module::text
 and b.metadata->'pdvCountingProfile'->>'cameraId'=p_camera::text) then return null; end if;
 -- Do not accumulate concurrent expensive reviews for the same organization.
 if exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_contextual_claim_v1' and a.created_at>now()-interval '3 minutes'
 and not exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.action='pdv_legacy_contextual_result_v1' and f.entity_id=a.entity_id)) then return null; end if;
 select r.sale_id,r.terminal_id,r.revision,m.branch_code,r.receipt,
 jsonb_build_array(r.module_id,r.terminal_id,r.sale_id)::text as sale_key,
 x.clips into chosen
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
 and not coalesce((public.pdv_local_visual_resolution_v1(p_org,r.module_id,r.terminal_id,r.sale_id)->>'matched')::boolean,false)
 order by r.sale_received_at,r.sale_id limit 1;
 if not found then return null; end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values(p_org,null,'pdv_legacy_contextual_claim_v1','pdv_sale',chosen.sale_key,jsonb_build_object('revision',chosen.revision,'clips',chosen.clips,'scope','individual_checkout','mode','diagnostic'))
 returning id into permit;
 return jsonb_build_object('key',chosen.sale_key,'permit',permit::text,'saleId',chosen.sale_id,'terminalId',chosen.terminal_id,'branchCode',chosen.branch_code,'revision',chosen.revision,'clips',chosen.clips);
end $function$;

CREATE OR REPLACE FUNCTION public.agent_pdv_sales_page_v2(p_org uuid, p_cameras uuid[], p_from timestamp with time zone, p_to timestamp with time zone, p_terminal text, p_fiscal text, p_limit integer, p_cursor_at timestamp with time zone, p_cursor_module uuid, p_cursor_sale text, p_review text, p_direction text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with fiscal as materialized (
  select r.sale_received_at,r.module_id,r.sale_id,r.terminal_id,r.revision,r.receipt,m.provider,m.branch_code,t.camera_id,t.zone_id
  from public.agent_pdv_modules m
  join public.agent_pdv_receipts r on r.module_id=m.id
  join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
  join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
  where m.organization_id=p_org and m.enabled and m.activated_at is not null
    and cardinality(p_cameras) between 1 and 500 and c.id=any(p_cameras)
    and p_from<p_to and r.sale_received_at>=p_from and r.sale_received_at<p_to
    and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)
    and m.provider='syndata'
    and (p_terminal='' or r.terminal_id=p_terminal)
    and case p_fiscal
      when 'all' then true
      when 'cancelled' then case when r.receipt->>'cancelledUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$' then (r.receipt->>'cancelledUnits')::numeric>0 else false end
      when 'reversed' then r.receipt->>'isReversed'='true'
      when 'regular' then r.receipt->>'isReversed'='false' and r.receipt->>'cancelledUnits'='0.000'
      else false end
 ), scoped as materialized (
   select f.*, e.possible_items,e.limited
   from fiscal f
   left join lateral (
    select (d.decision->>'possibleItems')::integer possible_items,coalesce((d.decision->>'limited')::boolean,true) limited
    from (select public.pdv_local_visual_resolution_v1(p_org,f.module_id,f.terminal_id,f.sale_id) decision) d
    where p_review='difference' and not coalesce((d.decision->>'thirdPending')::boolean,false)
   ) e on true
   where p_review='all' or (
    p_review='difference' and f.receipt->>'hasPaymentRecord'='true' and f.receipt->>'isReversed'='false'
    and e.possible_items between 1 and 100
    and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(f.receipt->'fiscalDetails'->'items')='array' then f.receipt->'fiscalDetails'->'items' else '[]'::jsonb end) i where upper(btrim(coalesce(i->>'unit','')))<>'UN')
    and case when f.receipt->>'registeredUnits' ~ '^[0-9]{1,11}[.]000$'
      and f.receipt->>'cancelledUnits' ~ '^[0-9]{1,11}[.][0-9]{3}$'
      then (f.receipt->>'registeredUnits')::numeric between 0 and 1000
         and (f.receipt->>'registeredUnits')::numeric<>e.possible_items
      else false end
   )
 ), anchor as (
   select sale_received_at,module_id,sale_id from scoped
   where module_id=p_cursor_module and sale_id=p_cursor_sale
   and date_trunc('milliseconds',sale_received_at)=p_cursor_at
 ), selected as (
   select s.* from scoped s
   where (p_cursor_at is null and p_cursor_module is null and p_cursor_sale is null)
      or exists(select 1 from anchor a where
       (p_direction='older' and (s.sale_received_at,s.module_id,s.sale_id)<(a.sale_received_at,a.module_id,a.sale_id))
       or (p_direction='newer' and (s.sale_received_at,s.module_id,s.sale_id)>(a.sale_received_at,a.module_id,a.sale_id)))
   order by
     case when p_direction='older' then s.sale_received_at end desc,
     case when p_direction='older' then s.module_id end desc,
     case when p_direction='older' then s.sale_id end desc,
     case when p_direction='newer' then s.sale_received_at end asc,
     case when p_direction='newer' then s.module_id end asc,
     case when p_direction='newer' then s.sale_id end asc
   limit least(greatest(coalesce(p_limit,0),0),5000)+1
 )
 select case when p_limit not between 1 and 5000 or p_limit is null
    or p_fiscal not in ('all','cancelled','reversed','regular')
    or p_review is null or p_review not in ('all','difference') or p_direction is null or p_direction not in ('older','newer')
    or (p_cursor_at is not null or p_cursor_module is not null or p_cursor_sale is not null) and not exists(select 1 from anchor)
   then null else jsonb_build_object(
    'total',(select count(*) from scoped),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'scope',jsonb_build_object('id',s.module_id,'provider',s.provider,'branch_code',s.branch_code),
      'row',jsonb_build_object('module_id',s.module_id,'sale_id',s.sale_id,'terminal_id',s.terminal_id,'revision',s.revision,'receipt',s.receipt),
      'binding',jsonb_build_object('module_id',s.module_id,'terminal_id',s.terminal_id,'camera_id',s.camera_id,'zone_id',s.zone_id),
      'estimate',case when p_review='difference' then jsonb_build_object('possibleItems',s.possible_items,'limited',s.limited) else null end
    ) order by
     case when p_direction='older' then s.sale_received_at end desc,
     case when p_direction='older' then s.module_id end desc,
     case when p_direction='older' then s.sale_id end desc,
     case when p_direction='newer' then s.sale_received_at end asc,
     case when p_direction='newer' then s.module_id end asc,
     case when p_direction='newer' then s.sale_id end asc) from selected s),'[]'::jsonb)
   ) end
$function$;
revoke all on function public.pdv_local_visual_resolution_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.pdv_local_visual_resolution_v1(uuid,uuid,text,text) to service_role;

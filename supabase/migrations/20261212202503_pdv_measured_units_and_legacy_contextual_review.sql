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
    select greatest(
      coalesce(max(cl.analysis_counter_visible_items) filter(where cl.analysis_counter_visible_items between 1 and 100),0),
      case when count(*)=1 then coalesce(max(cl.analysis_probable_items) filter(where cl.analysis_probable_items between 1 and 100),0) else 0 end
    ) as possible_items,
    (count(*)<>1 or bool_or(cl.analysis_count_limited is distinct from false)
      or count(*) filter(where cl.analysis_counter_visible_items between 1 and 100)>0) as limited
    from public.pdv_sale_clips cl
    where p_review='difference' and cl.organization_id=p_org and cl.local_module_id=f.module_id
      and cl.branch_code=f.branch_code and cl.terminal_id=f.terminal_id and cl.sale_id=f.sale_id
      and cl.camera_id=f.camera_id and cl.zone_id=f.zone_id
    having count(*) between 1 and 8
       and min(cl.part_count)=count(*) and max(cl.part_count)=count(*)
       and count(distinct cl.part_index)=count(*) and min(cl.part_index)=0 and max(cl.part_index)=count(*)-1
       and bool_and(cl.status='ready' and cl.analysis_state='analyzed' and cl.expires_at>now())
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
 order by r.sale_received_at,r.sale_id limit 1;
 if not found then return null; end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values(p_org,null,'pdv_legacy_contextual_claim_v1','pdv_sale',chosen.sale_key,jsonb_build_object('revision',chosen.revision,'clips',chosen.clips,'scope','individual_checkout','mode','diagnostic'))
 returning id into permit;
 return jsonb_build_object('key',chosen.sale_key,'permit',permit::text,'saleId',chosen.sale_id,'terminalId',chosen.terminal_id,'branchCode',chosen.branch_code,'revision',chosen.revision,'clips',chosen.clips);
end $function$;
revoke all on function public.claim_legacy_pdv_contextual_review_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.claim_legacy_pdv_contextual_review_v1(uuid,uuid,uuid,text) to service_role;

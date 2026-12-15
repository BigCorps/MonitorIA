-- Retry only completed technical failures known to precede all paid calls; retain the existing two-permit ceiling.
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
 select s.j into chosen
 from candidates r
 join public.agent_pdv_terminals t on t.module_id=r.module_id and t.terminal_id=r.terminal_id and t.camera_id=p_camera
 cross join lateral(select public.pdv_legacy_multipart_source_v1(p_org,p_module,r.terminal_id,r.sale_id) j)s
 cross join lateral(select public.pdv_local_visual_resolution_v1(p_org,p_module,r.terminal_id,r.sale_id) d)v
 where r.module_id=p_module and r.sale_received_at>=p_from::timestamptz and s.j is not null
 and not coalesce((v.d->>'matched')::boolean,false) and not(v.d->>'stage' is not distinct from '3' and v.d->>'possibleItems' is not null)
 and (v.d->>'possibleItems' is null or exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=r.terminal_id and c.sale_id=r.sale_id and public.pdv_legacy_multipart_live_v1(p_org,c.id)))
 and (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=s.j->>'key' and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips')<2
 and not exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=s.j->>'key' and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips'
  and (a.created_at>now()-interval '6 minutes' or exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.action='pdv_legacy_multipart_result_v1' and f.entity_id=a.entity_id and f.metadata->>'permit'=a.id::text
 and not (
 f.metadata->'outcome'='null'::jsonb
 and f.metadata->>'reason' in ('joint_source_unavailable','joint_frame_sign_unavailable','joint_frame_missing','joint_video_unavailable','joint_session_unavailable','joint_manifest_unavailable')
 and (f.metadata->>'providerAttempts'='0' or (not(f.metadata ? 'providerAttempts') and f.metadata->'evidence'='[]'::jsonb and f.metadata->>'reason'='joint_source_unavailable'))
 ))))
 order by r.sale_received_at desc,r.sale_id desc limit 1;
 if chosen is null then return null;end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata) values(p_org,null,'pdv_legacy_multipart_claim_v1','pdv_sale',chosen->>'key',jsonb_build_object('revision',chosen->'revision','clips',chosen->'clips')) returning id into permit;
 return chosen||jsonb_build_object('permit',permit::text);
end $function$;
CREATE OR REPLACE FUNCTION public.pdv_legacy_multipart_resolution_v1(p_org uuid, p_module uuid, p_terminal text, p_sale text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with source as (select public.pdv_legacy_multipart_source_v1(p_org,p_module,p_terminal,p_sale) j), resolved as (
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
revoke all on function public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text),public.pdv_legacy_multipart_resolution_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text),public.pdv_legacy_multipart_resolution_v1(uuid,uuid,text,text) to service_role;

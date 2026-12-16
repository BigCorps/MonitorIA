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
CREATE OR REPLACE FUNCTION public.claim_pdv_counter_review(p_org uuid)
 RETURNS TABLE(clip_id uuid, is_test boolean, source_digest text, source_video_sha256 text, test_previous_zone_hash text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare ctl public.pdv_counter_review_controls%rowtype; chosen record;
begin
 select * into ctl from public.pdv_counter_review_controls c where c.organization_id=p_org for update;
 if not found or not exists(select 1 from public.pdv_temporal_gates g where g.organization_id=p_org and g.enabled) then return;end if;
 if exists(select 1 from public.pdv_counter_review_runs r where r.organization_id=p_org and r.state='running' and r.created_at>now()-interval '6 minutes') then return;end if;
 -- A timed-out worker cannot hold the row forever. Only the authorized continuous pilot is retried.
 if ctl.allow_inconclusive_canary then
  update public.pdv_counter_review_runs r set state='failed',finished_at=now(),reason='review_timeout_after_retry'
  where r.organization_id=p_org and r.state='running' and not r.is_test and r.created_at<=now()-interval '6 minutes'
  and exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_counter_review_retry_v1' and a.entity_type='pdv_sale_clip' and a.entity_id=r.clip_id::text);
 end if;
 with eligible as materialized (
 select c.id,c.content_sha256,t.digest,coalesce(c.id=ctl.test_clip_id,false) test,c.local_module_id,c.terminal_id,c.sale_id,c.part_count,c.requested_start_at
 from public.pdv_sale_clips c join public.pdv_temporal_sessions t on t.organization_id=c.organization_id and t.session_id=c.id and t.camera_id=c.camera_id
 where c.organization_id=p_org and c.status='ready' and c.analysis_state='analyzed' and c.visual_submitted
 and c.expires_at>now() and c.content_sha256 is not null and t.state='done' and t.expires_at>now()+interval '90 seconds'
 and (not exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id) or
  (ctl.allow_inconclusive_canary and c.id is distinct from ctl.test_clip_id and c.local_module_id is not null and
   exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id and r.organization_id=p_org and r.state='running' and not r.is_test and r.created_at<=now()-interval '6 minutes' and r.finished_at is null and r.published_at is null and r.provider_usage is null and r.source_digest=t.digest and r.source_video_sha256=c.content_sha256)
   and not exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_counter_review_retry_v1' and a.entity_type='pdv_sale_clip' and a.entity_id=c.id::text)))
 and (c.id=ctl.test_clip_id or (ctl.auto_enabled_at is not null and c.requested_start_at>=ctl.auto_enabled_at
   and ((ctl.verified_review_at is not null and not ctl.allow_inconclusive_canary) or (ctl.allow_inconclusive_canary and p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and c.local_module_id='0d785477-2698-4916-b5f1-b1c5ff0a4853'::uuid and c.camera_id='ae08e44e-537d-43bd-bf12-650744401047'::uuid)
     or exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=ctl.test_clip_id and r.organization_id=p_org
       and ((r.state='done' and r.published_at is not null) or
         (ctl.allow_inconclusive_canary and r.is_test and r.state='inconclusive' and r.reason='no_corroboration'
         and r.finished_at is not null and r.provider_usage->>'status'='known' and r.provider_usage->>'providerCalls'='1'))))))
 and (not ctl.allow_inconclusive_canary or exists(
   select 1 from public.agent_pdv_modules m
   join public.agent_pdv_terminals b on b.module_id=m.id and b.terminal_id=c.terminal_id and b.camera_id=c.camera_id and b.zone_id=c.zone_id
   join public.agent_pdv_receipts receipt on receipt.module_id=m.id and receipt.sale_id=c.sale_id and receipt.terminal_id=c.terminal_id
   where m.organization_id=p_org and m.id=c.local_module_id and m.agent_id=c.agent_id
   and ((p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and m.id='0d785477-2698-4916-b5f1-b1c5ff0a4853'::uuid and c.camera_id='ae08e44e-537d-43bd-bf12-650744401047'::uuid) or exists(select 1 from public.pdv_sale_clips seed where seed.id=ctl.test_clip_id and seed.organization_id=p_org and seed.local_module_id=m.id and seed.camera_id=c.camera_id and seed.agent_id=c.agent_id))
   and m.provider='syndata' and m.enabled and not m.paused
   and receipt.receipt->>'hasPaymentRecord'='true' and receipt.receipt->>'isReversed'='false'
 ))

 ), verdicts as materialized (
 select c.*,case when c.test or c.local_module_id is null then null else public.pdv_local_visual_resolution_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id) end as decision from eligible c
 )
 select c.id,c.content_sha256,c.digest,c.test into chosen from verdicts c
 where (c.test or c.local_module_id is null or c.part_count=1 or (not public.pdv_legacy_multipart_live_v1(p_org,c.id) and (public.pdv_legacy_multipart_source_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id) is null or c.decision->>'possibleItems' is not null)))
 and (c.test or c.local_module_id is null or not coalesce((c.decision->>'matched')::boolean,false))
 order by c.test desc,c.requested_start_at asc limit 1;
 if not found then return;end if;
 -- Preserve the previous attempt before resetting only its expired reservation.
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 select p_org,null,'pdv_counter_review_retry_v1','pdv_sale_clip',r.clip_id::text,jsonb_build_object('previousCreatedAt',r.created_at,'sourceDigest',r.source_digest,'sourceVideoSha256',r.source_video_sha256,'reason','worker_timeout_no_persisted_result','previousUsage','unknown')
 from public.pdv_counter_review_runs r where r.clip_id=chosen.id and r.organization_id=p_org and r.state='running' and not r.is_test and r.created_at<=now()-interval '6 minutes' and r.finished_at is null and r.published_at is null and r.provider_usage is null;
 return query insert into public.pdv_counter_review_runs as run(clip_id,organization_id,is_test,source_digest,source_video_sha256)
 values(chosen.id,p_org,chosen.test,chosen.digest,chosen.content_sha256)
 on conflict on constraint pdv_counter_review_runs_pkey do update set created_at=excluded.created_at
 where ctl.allow_inconclusive_canary and not run.is_test and run.organization_id=p_org and run.state='running' and run.finished_at is null and run.published_at is null and run.provider_usage is null and run.created_at<=now()-interval '6 minutes' and run.source_digest=excluded.source_digest and run.source_video_sha256=excluded.source_video_sha256
 returning run.clip_id,run.is_test,run.source_digest,run.source_video_sha256,ctl.test_previous_zone_hash;
end $function$;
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
 else jsonb_build_object('possibleItems',null,'limited',true,'stage',null,'matched',false,'thirdPending',(id is null and sold_at>now()-interval '10 minutes') or (id is not null and result_id is null and created_at>now()-interval '6 minutes'),'jointFailed',(id is null and (sold_at<=now()-interval '10 minutes')) or (id is not null and (result_id is not null or created_at<=now()-interval '6 minutes'))) end
 from resolved
$function$;

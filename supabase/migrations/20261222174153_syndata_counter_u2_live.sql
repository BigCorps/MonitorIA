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
   and ((ctl.verified_review_at is not null and not ctl.allow_inconclusive_canary) or (ctl.allow_inconclusive_canary and p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and ((c.local_module_id='0d785477-2698-4916-b5f1-b1c5ff0a4853'::uuid and c.camera_id='ae08e44e-537d-43bd-bf12-650744401047'::uuid) or (c.local_module_id='a9d33d7c-c98c-4199-8de0-3db8fee7caf8'::uuid and c.camera_id='146e60d1-edee-4d7b-8cf0-8943969977b6'::uuid and c.agent_id='366c6849-2646-450a-9f22-4c43afc157ba'::uuid and c.terminal_id='2' and c.zone_id='7301abfd-2c26-43c1-bbe5-c4327a6463e2'::uuid))) or (ctl.allow_inconclusive_canary and p_org='cfb8a0b6-795b-4e52-a655-e3650a0ac1be'::uuid and c.local_module_id='c37e71aa-8dcb-4755-addf-34ca22230a9a'::uuid and c.camera_id='9c599c12-f640-42db-b39c-5d92df26a285'::uuid and c.agent_id='e740cb61-1a45-4f06-b8ed-03fcea12b52f'::uuid)
     or exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=ctl.test_clip_id and r.organization_id=p_org
       and ((r.state='done' and r.published_at is not null) or
         (ctl.allow_inconclusive_canary and r.is_test and r.state='inconclusive' and r.reason='no_corroboration'
         and r.finished_at is not null and r.provider_usage->>'status'='known' and r.provider_usage->>'providerCalls'='1'))))))
 and (not ctl.allow_inconclusive_canary or exists(
   select 1 from public.agent_pdv_modules m
   join public.agent_pdv_terminals b on b.module_id=m.id and b.terminal_id=c.terminal_id and b.camera_id=c.camera_id and b.zone_id=c.zone_id
   join public.agent_pdv_receipts receipt on receipt.module_id=m.id and receipt.sale_id=c.sale_id and receipt.terminal_id=c.terminal_id
   where m.organization_id=p_org and m.id=c.local_module_id and m.agent_id=c.agent_id
   and ((p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and ((m.id='0d785477-2698-4916-b5f1-b1c5ff0a4853'::uuid and c.camera_id='ae08e44e-537d-43bd-bf12-650744401047'::uuid) or (m.id='a9d33d7c-c98c-4199-8de0-3db8fee7caf8'::uuid and c.camera_id='146e60d1-edee-4d7b-8cf0-8943969977b6'::uuid and c.agent_id='366c6849-2646-450a-9f22-4c43afc157ba'::uuid and c.terminal_id='2' and c.zone_id='7301abfd-2c26-43c1-bbe5-c4327a6463e2'::uuid))) or (p_org='cfb8a0b6-795b-4e52-a655-e3650a0ac1be'::uuid and m.id='c37e71aa-8dcb-4755-addf-34ca22230a9a'::uuid and c.camera_id='9c599c12-f640-42db-b39c-5d92df26a285'::uuid and c.agent_id='e740cb61-1a45-4f06-b8ed-03fcea12b52f'::uuid) or exists(select 1 from public.pdv_sale_clips seed where seed.id=ctl.test_clip_id and seed.organization_id=p_org and seed.local_module_id=m.id and seed.camera_id=c.camera_id and seed.agent_id=c.agent_id))
   and (m.provider='syndata' or (m.provider='onii' and p_org='cfb8a0b6-795b-4e52-a655-e3650a0ac1be'::uuid and m.id='c37e71aa-8dcb-4755-addf-34ca22230a9a'::uuid and c.camera_id='9c599c12-f640-42db-b39c-5d92df26a285'::uuid and c.agent_id='e740cb61-1a45-4f06-b8ed-03fcea12b52f'::uuid)) and m.enabled and not m.paused
   and receipt.receipt->>'hasPaymentRecord'='true' and receipt.receipt->>'isReversed'='false'
 ))

 ), verdicts as materialized (
 select c.*,case when c.test or c.local_module_id is null then null else public.pdv_local_visual_resolution_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id) end as decision from eligible c
 )
 select c.id,c.content_sha256,c.digest,c.test into chosen from verdicts c
 where (c.test or c.local_module_id is null or c.part_count=1 or (not public.pdv_legacy_multipart_live_v1(p_org,c.id) and (public.pdv_legacy_multipart_source_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id) is null or c.decision->>'possibleItems' is not null)))
 and (c.test or c.local_module_id is null or not coalesce((c.decision->>'matched')::boolean,false))
 order by c.test desc,
 -- Limit backlog interference during the one-time recovery window only.
 case when p_org='f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid and now()<'2026-12-23 01:20Z' and c.requested_start_at>=now()-interval '20 minutes' then 0 else 1 end,
 c.requested_start_at asc limit 1;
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
end $function$
;

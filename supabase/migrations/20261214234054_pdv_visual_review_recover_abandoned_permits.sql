-- Bounded recovery for abandoned visual review reservations; no fiscal or video mutation.
set lock_timeout='3s';
create index if not exists audit_logs_pdv_review_lookup_idx on public.audit_logs(organization_id,action,entity_id,id desc) where action in ('pdv_legacy_multipart_claim_v1','pdv_legacy_multipart_result_v1','pdv_legacy_contextual_claim_v1','pdv_legacy_contextual_result_v1','pdv_counter_review_retry_v1');
create index if not exists pdv_sale_clips_local_sale_idx on public.pdv_sale_clips(organization_id,local_module_id,terminal_id,sale_id,part_index) where local_module_id is not null;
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
 if (select count(*) from public.pdv_counter_review_runs r where r.organization_id=p_org and r.created_at>=now()-interval '24 hours')>=250 then return;end if;
 -- A timed-out worker cannot hold the row forever. Only the authorized continuous pilot is retried.
 if ctl.allow_inconclusive_canary then
  update public.pdv_counter_review_runs r set state='failed',finished_at=now(),reason='review_timeout_after_retry'
  where r.organization_id=p_org and r.state='running' and not r.is_test and r.created_at<=now()-interval '6 minutes'
  and exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_counter_review_retry_v1' and a.entity_type='pdv_sale_clip' and a.entity_id=r.clip_id::text);
 end if;
 select c.id,c.content_sha256,t.digest,coalesce(c.id=ctl.test_clip_id,false) test into chosen
 from public.pdv_sale_clips c join public.pdv_temporal_sessions t on t.organization_id=c.organization_id and t.session_id=c.id and t.camera_id=c.camera_id
 where c.organization_id=p_org and c.status='ready' and c.analysis_state='analyzed' and c.visual_submitted
 and c.expires_at>now() and c.content_sha256 is not null and t.state='done' and t.expires_at>now()+interval '90 seconds'
 and (not exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id) or
  (ctl.allow_inconclusive_canary and c.id is distinct from ctl.test_clip_id and c.local_module_id is not null and
   exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id and r.organization_id=p_org and r.state='running' and not r.is_test and r.created_at<=now()-interval '6 minutes' and r.finished_at is null and r.published_at is null and r.provider_usage is null and r.source_digest=t.digest and r.source_video_sha256=c.content_sha256)
   and not exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_counter_review_retry_v1' and a.entity_type='pdv_sale_clip' and a.entity_id=c.id::text)))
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
 and (c.id=ctl.test_clip_id or c.local_module_id is null or c.part_count=1 or (not public.pdv_legacy_multipart_live_v1(p_org,c.id) and (public.pdv_legacy_multipart_source_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id) is null or public.pdv_local_visual_resolution_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id)->>'possibleItems' is not null)))
 and (c.id=ctl.test_clip_id or c.local_module_id is null or not coalesce((public.pdv_local_visual_resolution_v1(p_org,c.local_module_id,c.terminal_id,c.sale_id)->>'matched')::boolean,false))
 order by coalesce(c.id=ctl.test_clip_id,false) desc,c.requested_start_at asc limit 1;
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
 select s.j into chosen
 from public.agent_pdv_receipts r
 join public.agent_pdv_terminals t on t.module_id=r.module_id and t.terminal_id=r.terminal_id and t.camera_id=p_camera
 cross join lateral(select public.pdv_legacy_multipart_source_v1(p_org,p_module,r.terminal_id,r.sale_id) j)s
 cross join lateral(select public.pdv_local_visual_resolution_v1(p_org,p_module,r.terminal_id,r.sale_id) d)v
 where r.module_id=p_module and r.sale_received_at>=p_from::timestamptz and s.j is not null
 and not coalesce((v.d->>'matched')::boolean,false) and not(v.d->>'stage' is not distinct from '3' and v.d->>'possibleItems' is not null)
 and (v.d->>'possibleItems' is null or exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.local_module_id=p_module and c.terminal_id=r.terminal_id and c.sale_id=r.sale_id and public.pdv_legacy_multipart_live_v1(p_org,c.id)))
 and (select count(*) from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=s.j->>'key' and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips')<2
 and not exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=s.j->>'key' and a.metadata->'revision'=s.j->'revision' and a.metadata->'clips'=s.j->'clips'
  and (a.created_at>now()-interval '6 minutes' or exists(select 1 from public.audit_logs f where f.organization_id=p_org and f.action='pdv_legacy_multipart_result_v1' and f.entity_id=a.entity_id and f.metadata->>'permit'=a.id::text)))
 order by r.sale_received_at desc,r.sale_id desc limit 1;
 if chosen is null then return null;end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata) values(p_org,null,'pdv_legacy_multipart_claim_v1','pdv_sale',chosen->>'key',jsonb_build_object('revision',chosen->'revision','clips',chosen->'clips')) returning id into permit;
 return chosen||jsonb_build_object('permit',permit::text);
end $function$;
revoke all on function public.claim_pdv_counter_review(uuid),public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.claim_pdv_counter_review(uuid),public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text) to service_role;

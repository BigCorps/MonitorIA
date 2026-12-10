-- CANDIDATE ONLY: review and isolated DB tests before migration.
-- Depends on operational-schema-candidate.sql. No seeds or production writes.
begin;
create function public.pdv_webhook_clip_grant_v1(p_org uuid,p_clip uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(
  select 1 from public.pdv_sale_clips cl
  join public.agent_pdv_modules m on m.id=cl.local_module_id and m.organization_id=cl.organization_id
    and m.agent_id=cl.agent_id and m.branch_code=cl.branch_code
  join public.pdv_webhook_integrations_v1 w on w.module_id=m.id and w.terminal_id=cl.terminal_id
  join public.agent_pdv_receipts r on r.module_id=m.id and r.sale_id=cl.sale_id and r.terminal_id=cl.terminal_id
  join public.agent_pdv_terminals b on b.module_id=m.id and b.terminal_id=cl.terminal_id
    and b.camera_id=cl.camera_id and b.zone_id=cl.zone_id
  join public.agents a on a.id=m.agent_id and a.organization_id=m.organization_id and a.site_id=m.site_id and a.status<>'disabled'
  join public.agent_cameras ac on ac.agent_id=a.id and ac.camera_id=cl.camera_id and ac.enabled
  join public.cameras c on c.id=cl.camera_id and c.organization_id=p_org and c.site_id=m.site_id and c.pairing_status='paired'
  join public.pdv_temporal_gates g on g.organization_id=p_org and g.enabled
  join public.camera_entitlements e on e.organization_id=p_org and e.camera_id=c.id and e.monitoring_allowed and e.clip_enabled and e.plan_code='intensive'
  cross join lateral public.pdv_active_local_zone(p_org,c.id,b.zone_id) z
  where cl.organization_id=p_org and cl.id=p_clip and cl.status='ready' and cl.expires_at>now()
   and cl.content_sha256 ~ '^[a-f0-9]{64}$' and cl.byte_size>0
   and m.provider='mini_marketing' and m.enabled and not m.paused and m.activated_at is not null
   and w.enabled and w.projection_enabled and w.expires_at>now()
   and r.sale_received_at>=greatest(m.activated_at,coalesce(m.sales_visible_from,m.activated_at))
   and r.receipt->>'source'=m.provider and r.receipt->>'hasPaymentRecord'='true'
   and exists(select 1 from storage.objects o where o.bucket_id='pdv-sale-clips'
    and o.name=p_org::text||'/'||cl.camera_id::text||'/'||cl.id::text||'.mp4'
    and (o.metadata->>'size')::bigint=cl.byte_size)
 );
$$;
revoke all on function public.pdv_webhook_clip_grant_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_webhook_clip_grant_v1(uuid,uuid) to service_role;

-- Allow verified local PDV recovery, retaining exact receipt scope, existing reservation and media checks.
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
          and ba.metadata->'pdvCountingProfile'->>'mode'='continuous_passage_v1'
          and ba.metadata->'pdvCountingProfile'->>'enabled'='true'
          and ba.metadata->'pdvCountingProfile'->>'cameraId'=cl.camera_id::text
          and ba.metadata->'pdvCountingProfile'->>'moduleId'=m.id::text
          and (ba.metadata->'pdvCountingProfile'->>'effectiveFrom')::timestamptz<=cl.requested_start_at)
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
    and (m.provider='syndata' or (m.provider='mini_marketing' and cl.status='ready'
      and public.pdv_webhook_clip_grant_v1(p_org,cl.id)))
    and p_sequence->'localReceipt'->>'provider'=m.provider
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
revoke all on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb) to service_role;


create or replace function public.claim_pdv_counter_review(p_org uuid)
returns table(clip_id uuid,is_test boolean,source_digest text,source_video_sha256 text,test_previous_zone_hash text)
language plpgsql set search_path to ''
as $function$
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
 -- Webhook reviews need their own exact active grant, and an explicitly
 -- chosen canary in the same module/camera. No new inconclusive opt-in.
 and (not exists(select 1 from public.agent_pdv_modules mm where mm.id=c.local_module_id and mm.provider='mini_marketing')
   or (not ctl.allow_inconclusive_canary and public.pdv_webhook_clip_grant_v1(p_org,c.id)
      and exists(select 1 from public.pdv_sale_clips seed
        where seed.id=ctl.test_clip_id and seed.organization_id=p_org
        and seed.local_module_id=c.local_module_id and seed.camera_id=c.camera_id
        and seed.agent_id=c.agent_id and seed.terminal_id=c.terminal_id and seed.zone_id=c.zone_id)))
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
 order by coalesce(c.id=ctl.test_clip_id,false) desc,c.requested_start_at asc limit 1;
 if not found then return;end if;
 return query insert into public.pdv_counter_review_runs as run(clip_id,organization_id,is_test,source_digest,source_video_sha256)
 values(chosen.id,p_org,chosen.test,chosen.digest,chosen.content_sha256)
 on conflict on constraint pdv_counter_review_runs_pkey do nothing
 returning run.clip_id,run.is_test,run.source_digest,run.source_video_sha256,ctl.test_previous_zone_hash;
end $function$;

revoke all on function public.claim_pdv_counter_review(uuid) from public,anon,authenticated;
grant execute on function public.claim_pdv_counter_review(uuid) to service_role;


-- Discover a bounded, explicitly opted-in review scope; claim still enforces
-- the original canary, concurrency and daily cap. No implicit cost approval.
create function public.pdv_webhook_counter_review_orgs_v1()
returns table(organization_id uuid)
language sql stable security invoker set search_path='' as $$
 select ctl.organization_id
 from public.pdv_counter_review_controls ctl
 join public.pdv_sale_clips seed on seed.id=ctl.test_clip_id and seed.organization_id=ctl.organization_id
 where not ctl.allow_inconclusive_canary
   and public.pdv_webhook_clip_grant_v1(ctl.organization_id,seed.id)
   and exists(select 1 from public.pdv_sale_clips c
     join public.pdv_temporal_sessions t on t.organization_id=c.organization_id and t.session_id=c.id and t.camera_id=c.camera_id
     where c.organization_id=ctl.organization_id and c.local_module_id=seed.local_module_id
       and c.camera_id=seed.camera_id and c.agent_id=seed.agent_id and c.zone_id=seed.zone_id and c.terminal_id=seed.terminal_id
       and c.status='ready' and c.analysis_state='analyzed' and c.visual_submitted and c.expires_at>now()
       and t.state='done' and t.expires_at>now()+interval '90 seconds'
       and (c.id=ctl.test_clip_id or (ctl.auto_enabled_at is not null and c.requested_start_at>=ctl.auto_enabled_at))
       and not exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id))
 order by ctl.organization_id limit 10
$$;
revoke all on function public.pdv_webhook_counter_review_orgs_v1() from public,anon,authenticated;
grant execute on function public.pdv_webhook_counter_review_orgs_v1() to service_role;
commit;

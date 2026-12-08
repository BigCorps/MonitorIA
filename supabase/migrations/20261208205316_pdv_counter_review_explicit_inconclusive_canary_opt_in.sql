alter table public.pdv_counter_review_controls
 add column if not exists allow_inconclusive_canary boolean not null default false;

-- Explicit operator opt-in only. Retain the original positive-canary requirement
-- for every other organization; do not relax per-clip publication validation.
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
 select c.id,c.content_sha256,t.digest,(c.id=ctl.test_clip_id) test into chosen
 from public.pdv_sale_clips c join public.pdv_temporal_sessions t on t.organization_id=c.organization_id and t.session_id=c.id and t.camera_id=c.camera_id
 where c.organization_id=p_org and c.status='ready' and c.analysis_state='analyzed' and c.visual_submitted
 and c.expires_at>now() and c.content_sha256 is not null and t.state='done' and t.expires_at>now()+interval '90 seconds'
 and not exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=c.id)
 and (c.id=ctl.test_clip_id or (ctl.auto_enabled_at is not null and c.requested_start_at>=ctl.auto_enabled_at
   and exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=ctl.test_clip_id and r.organization_id=p_org
     and ((r.state='done' and r.published_at is not null) or
       (ctl.allow_inconclusive_canary and r.is_test and r.state='inconclusive' and r.reason='no_corroboration'
       and r.finished_at is not null and r.provider_usage->>'status'='known' and r.provider_usage->>'providerCalls'='1')))))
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
 order by (c.id=ctl.test_clip_id) desc,c.requested_start_at asc limit 1;
 if not found then return;end if;
 return query insert into public.pdv_counter_review_runs as run(clip_id,organization_id,is_test,source_digest,source_video_sha256)
 values(chosen.id,p_org,chosen.test,chosen.digest,chosen.content_sha256)
 on conflict on constraint pdv_counter_review_runs_pkey do nothing
 returning run.clip_id,run.is_test,run.source_digest,run.source_video_sha256,ctl.test_previous_zone_hash;
end $function$;

revoke all on function public.claim_pdv_counter_review(uuid) from public,anon,authenticated;
grant execute on function public.claim_pdv_counter_review(uuid) to service_role;

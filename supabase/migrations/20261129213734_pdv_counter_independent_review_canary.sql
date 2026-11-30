set local lock_timeout='3s';
set local statement_timeout='25s';
create table public.pdv_counter_review_controls(
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 test_clip_id uuid not null references public.pdv_sale_clips(id) on delete cascade,
 test_previous_zone_hash text not null check(test_previous_zone_hash~'^[a-f0-9]{64}$'),
 auto_enabled_at timestamptz,
 created_at timestamptz not null default now()
);
create table public.pdv_counter_review_runs(
 clip_id uuid primary key references public.pdv_sale_clips(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 is_test boolean not null,
 state text not null default 'running' check(state in ('running','done','inconclusive','failed')),
 source_digest text not null check(source_digest~'^[a-f0-9]{64}$'),
 source_video_sha256 text not null check(source_video_sha256~'^[a-f0-9]{64}$'),
 created_at timestamptz not null default now(),
 finished_at timestamptz,
 zone_hash text check(zone_hash~'^[a-f0-9]{64}$'),
 visible_items integer check(visible_items between 1 and 100),
 snapshots jsonb not null default '[]'::jsonb check(jsonb_typeof(snapshots)='array' and jsonb_array_length(snapshots)<=12),
 provider_usage jsonb,
 reason text check(length(reason)<=80),
 published_at timestamptz
);
create index pdv_counter_review_runs_org_created_idx on public.pdv_counter_review_runs(organization_id,created_at desc);
alter table public.pdv_counter_review_controls enable row level security;
alter table public.pdv_counter_review_runs enable row level security;
revoke all on public.pdv_counter_review_controls,public.pdv_counter_review_runs from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_counter_review_controls,public.pdv_counter_review_runs to service_role;
create function public.claim_pdv_counter_review(p_org uuid)
returns table(clip_id uuid,is_test boolean,source_digest text,source_video_sha256 text,test_previous_zone_hash text)
language plpgsql set search_path='' as $f$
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
   and exists(select 1 from public.pdv_counter_review_runs r where r.clip_id=ctl.test_clip_id and r.state='done' and r.published_at is not null)))
 order by (c.id=ctl.test_clip_id) desc,c.requested_start_at asc limit 1;
 if not found then return;end if;
 return query insert into public.pdv_counter_review_runs as run(clip_id,organization_id,is_test,source_digest,source_video_sha256)
 values(chosen.id,p_org,chosen.test,chosen.digest,chosen.content_sha256)
 on conflict on constraint pdv_counter_review_runs_pkey do nothing
 returning run.clip_id,run.is_test,run.source_digest,run.source_video_sha256,ctl.test_previous_zone_hash;
end $f$;
revoke all on function public.claim_pdv_counter_review(uuid) from public,anon,authenticated;
grant execute on function public.claim_pdv_counter_review(uuid) to service_role;
create function public.finish_pdv_counter_review(p_org uuid,p_clip uuid,p_digest text,p_zone_hash text,p_count integer,p_snapshots jsonb,p_usage jsonb,p_reason text)
returns boolean language plpgsql set search_path='' as $f$
declare job public.pdv_counter_review_runs%rowtype; n integer;
begin
 select * into job from public.pdv_counter_review_runs r where r.organization_id=p_org and r.clip_id=p_clip and r.state='running' and r.source_digest=p_digest for update;
 if not found then return false;end if;
 if p_count is not null and (p_count not between 1 and 100 or p_zone_hash is null or p_zone_hash !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_snapshots)<>'array' or
 (select count(distinct x->>'evidenceId') from jsonb_array_elements(p_snapshots) x where x->>'visibleItems'=p_count::text and (x->>'confidence')::numeric>=0.8)<2) then return false;end if;
 update public.pdv_counter_review_runs r set state=case when p_count is not null then 'done' when p_reason in ('no_corroboration','provider_inconclusive') then 'inconclusive' else 'failed' end,finished_at=now(),zone_hash=p_zone_hash,visible_items=p_count,snapshots=coalesce(p_snapshots,'[]'::jsonb),provider_usage=p_usage,reason=p_reason
 where r.clip_id=p_clip;
 if p_count is not null and not job.is_test and exists(select 1 from public.pdv_counter_review_controls ctl where ctl.organization_id=p_org and ctl.auto_enabled_at is not null) then
  update public.pdv_sale_clips c set analysis_counter_visible_items=greatest(c.analysis_counter_visible_items,p_count),updated_at=now()
  where c.id=p_clip and c.organization_id=p_org and c.status='ready' and c.content_sha256=job.source_video_sha256 and c.expires_at>now()
  and exists(select 1 from public.pdv_temporal_sessions t where t.session_id=c.id and t.organization_id=p_org and t.digest=p_digest and t.expires_at>now());
  get diagnostics n=row_count;
  if n=1 then update public.pdv_counter_review_runs r set published_at=now() where r.clip_id=p_clip;end if;
 end if;
 return true;
end $f$;
revoke all on function public.finish_pdv_counter_review(uuid,uuid,text,text,integer,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.finish_pdv_counter_review(uuid,uuid,text,text,integer,jsonb,jsonb,text) to service_role;
-- Production-only test registration and profile adjustment were applied as scoped data operations; no customer seed on clean installs.

alter table public.pdv_local_inference_results drop constraint pdv_local_inference_results_engine_revision_check;
alter table public.pdv_local_inference_results add constraint pdv_local_inference_results_engine_revision_check check(engine_revision in ('qwen-v1','hybrid-v1','hybrid-v2'));
alter table public.pdv_local_inference_results add column hybrid_v1_report jsonb check(hybrid_v1_report is null or pg_column_size(hybrid_v1_report)<=40000);
alter table public.pdv_local_inference_workers add column luna_enabled boolean not null default false;
create table public.pdv_local_luna_reviews (
 clip_id uuid primary key references public.pdv_sale_clips(id) on delete cascade,
 agent_id uuid not null references public.pdv_local_inference_workers(agent_id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 video_sha256 text not null,
 zone_sha256 text not null,
 engine_revision text not null check(engine_revision='hybrid-v2'),
 status text not null check(status in ('reserved','running','completed','inconclusive')),
 permit_id uuid not null unique default gen_random_uuid(),
 expires_at timestamptz not null default now()+interval '3 minutes',
 report jsonb check(report is null or pg_column_size(report)<=65536),
 created_at timestamptz not null default now()
);
alter table public.pdv_local_luna_reviews enable row level security;
revoke all on public.pdv_local_luna_reviews from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.pdv_local_luna_reviews to service_role;
create index pdv_local_luna_reviews_worker_idx on public.pdv_local_luna_reviews(agent_id);
create function public.reserve_pdv_local_luna(p_agent uuid,p_org uuid,p_clip uuid,p_lease uuid,p_video text,p_zone text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare allowed public.pdv_local_inference_workers%rowtype; total bigint; used bigint; permit uuid;
begin
 if current_user <> 'service_role' then raise exception 'service_role_required'; end if;
 select * into allowed from public.pdv_local_inference_workers where agent_id=p_agent and organization_id=p_org and enabled and luna_enabled for update;
 if not found then return null; end if;
 if not exists(select 1 from public.pdv_local_inference_results r join public.pdv_sale_clips c on c.id=r.clip_id where r.clip_id=p_clip and r.agent_id=p_agent and r.organization_id=p_org and r.lease_id=p_lease and r.video_sha256=p_video and r.zone_sha256=p_zone and r.engine_revision='hybrid-v2' and r.status in ('candidate','inconclusive') and r.report#>>'{reviewRouting,needsComplement}'='true' and c.status='ready' and c.expires_at>now() and c.camera_id=allowed.camera_id) then return null; end if;
 select count(*) into total from public.pdv_local_inference_results where agent_id=p_agent and organization_id=p_org and status in ('candidate','inconclusive') and report is not null;
 select count(*) into used from public.pdv_local_luna_reviews where agent_id=p_agent and organization_id=p_org;
 if used>=floor(total/10.0) then return null; end if;
 insert into public.pdv_local_luna_reviews(clip_id,agent_id,organization_id,video_sha256,zone_sha256,engine_revision,status) values(p_clip,p_agent,p_org,p_video,p_zone,'hybrid-v2','reserved') on conflict(clip_id) do nothing returning permit_id into permit;
 return permit;
end; $$;
revoke all on function public.reserve_pdv_local_luna(uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.reserve_pdv_local_luna(uuid,uuid,uuid,uuid,text,text) to service_role;

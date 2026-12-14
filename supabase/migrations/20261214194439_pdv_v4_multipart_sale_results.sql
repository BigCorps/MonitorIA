-- Isolated sale-level results: original clips and V3/V4 per-clip history remain unchanged.
create table public.pdv_v4_multipart_results (
 anchor_id uuid primary key references public.pdv_sale_clips(id) on delete cascade,
 organization_id uuid not null,
 agent_id uuid not null,
 camera_id uuid not null,
 zone_id uuid not null,
 manifest_sha256 text not null check (manifest_sha256 ~ '^[a-f0-9]{64}$'),
 manifest jsonb not null check (jsonb_typeof(manifest)='array' and jsonb_array_length(manifest) between 2 and 8),
 zone_sha256 text not null check (zone_sha256 ~ '^[a-f0-9]{64}$'),
 lease_id uuid not null,
 lease_until timestamptz not null,
 status text not null check(status in ('claimed','review_pending','reviewing','completed','failed')),
 qwen_report jsonb,
 review_report jsonb,
 final jsonb,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.pdv_v4_multipart_results enable row level security;
revoke all on public.pdv_v4_multipart_results from public, anon, authenticated;
grant select,insert,update on public.pdv_v4_multipart_results to service_role;
create index pdv_v4_multipart_worker_idx on public.pdv_v4_multipart_results(organization_id,agent_id,camera_id,status,lease_until);
-- Select only complete, unexpired receipts belonging entirely to one worker.
-- No historical Agent transfer and no deletion of previous analyses.
create function public.pdv_v4_multipart_candidates(p_org uuid,p_agent uuid,p_camera uuid,p_limit integer default 24)
returns table(anchor_id uuid)
language sql stable security invoker set search_path='' as $$
 select a.id from public.pdv_sale_clips a
 where a.organization_id=p_org and a.agent_id=p_agent and a.camera_id=p_camera
 and a.local_module_id is null and a.part_index=0 and a.part_count between 2 and 8
 and a.status='ready' and a.expires_at>now() and not a.visual_submitted
 and not exists(select 1 from public.pdv_v4_multipart_results r where r.anchor_id=a.id)
 and (select count(*) from public.pdv_sale_clips c where c.organization_id=a.organization_id
   and c.branch_code=a.branch_code and c.terminal_id=a.terminal_id and c.sale_id=a.sale_id)=a.part_count
 and not exists(select 1 from public.pdv_sale_clips c where c.organization_id=a.organization_id
   and c.branch_code=a.branch_code and c.terminal_id=a.terminal_id and c.sale_id=a.sale_id
   and (c.agent_id<>a.agent_id or c.camera_id<>a.camera_id or c.zone_id<>a.zone_id or c.part_count<>a.part_count
    or c.part_index<0 or c.part_index>=a.part_count or c.status<>'ready' or c.expires_at<=now()
    or c.visual_submitted or c.local_module_id is not null or c.content_sha256 is null or c.byte_size is null
    or c.actual_duration_seconds is null))
 order by a.expires_at,a.requested_start_at,a.id limit greatest(1,least(p_limit,60));
$$;
revoke all on function public.pdv_v4_multipart_candidates(uuid,uuid,uuid,integer) from public, anon, authenticated;
grant execute on function public.pdv_v4_multipart_candidates(uuid,uuid,uuid,integer) to service_role;

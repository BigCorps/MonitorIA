create table public.pdv_local_inference_workers (
 agent_id uuid primary key references public.agents(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 camera_id uuid not null references public.cameras(id) on delete cascade,
 token_sha256 text not null unique check(token_sha256 ~ '^[a-f0-9]{64}$'),
 enabled boolean not null default false,
 created_at timestamptz not null default now()
);
create table public.pdv_local_inference_results (
 clip_id uuid primary key references public.pdv_sale_clips(id) on delete cascade,
 agent_id uuid not null references public.pdv_local_inference_workers(agent_id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 video_sha256 text not null check(video_sha256 ~ '^[a-f0-9]{64}$'),
 zone_sha256 text not null check(zone_sha256 ~ '^[a-f0-9]{64}$'),
 lease_id uuid not null,
 lease_until timestamptz not null,
 status text not null check(status in ('claimed','candidate','inconclusive')),
 report jsonb check(report is null or pg_column_size(report)<=32768),
 updated_at timestamptz not null default now()
);
alter table public.pdv_local_inference_workers enable row level security;
alter table public.pdv_local_inference_results enable row level security;
revoke all on public.pdv_local_inference_workers,public.pdv_local_inference_results from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.pdv_local_inference_workers,public.pdv_local_inference_results to service_role;
create index pdv_local_inference_results_worker_idx on public.pdv_local_inference_results(agent_id,status,lease_until);

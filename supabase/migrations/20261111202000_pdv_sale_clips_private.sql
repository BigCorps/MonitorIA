-- Receipt-led PDV video requests. OFF until both server and Agent opt in.
-- Private data; no browser roles have table or bucket access.
begin;
create table if not exists public.pdv_sale_clips(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 branch_code text not null,
 terminal_id text not null,
 sale_id text not null,
 camera_id uuid not null references public.cameras(id) on delete cascade,
 zone_id uuid not null,
 agent_id uuid not null references public.agents(id) on delete cascade,
 part_index integer not null check(part_index between 0 and 7),
 part_count integer not null check(part_count between 1 and 8),
 requested_start_at timestamptz not null,
 requested_end_at timestamptz not null,
 estimated_start boolean not null default false,
 status text not null default 'pending' check(status in ('pending','claimed','retry','ready','unavailable')),
 claim_token uuid null,
 lease_expires_at timestamptz null,
 attempts integer not null default 0 check(attempts between 0 and 8),
 next_attempt_at timestamptz not null default now(),
 byte_size integer null check(byte_size between 10000 and 104857600),
 preview_byte_size integer null check(preview_byte_size between 1024 and 524288),
 preview_sha256 text null check(preview_sha256 ~ '^[a-f0-9]{64}$'),
 visual_submitted boolean not null default false,
 analysis_state text not null default 'pending' check(analysis_state in ('pending','analyzed','inconclusive')),
 analysis_summary text null check(length(analysis_summary)<=500),
 analysis_movements jsonb not null default '[]'::jsonb check(jsonb_typeof(analysis_movements)='array' and jsonb_array_length(analysis_movements)<=8),
 analysis_saved_at timestamptz null,
 content_sha256 text null check(content_sha256 ~ '^[a-f0-9]{64}$'),
 actual_duration_seconds numeric(10,3) null check(actual_duration_seconds>0),
 error_code text null check(length(error_code)<=80),
 expires_at timestamptz not null,
 ready_at timestamptz null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(organization_id,branch_code,terminal_id,sale_id,part_index),
 foreign key(organization_id,branch_code,terminal_id,sale_id)
  references public.pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id)
  on delete cascade,
 check(requested_end_at>requested_start_at
   and requested_end_at-requested_start_at<=interval '180 seconds'),
 check(part_index<part_count),
 check(expires_at>requested_end_at)
);
create index if not exists pdv_sale_clips_agent_queue_idx on public.pdv_sale_clips(agent_id,status,next_attempt_at,requested_start_at);
create index if not exists pdv_sale_clips_receipt_idx on public.pdv_sale_clips(organization_id,branch_code,terminal_id,sale_id,part_index);
create index if not exists pdv_sale_clips_expiration_idx on public.pdv_sale_clips(expires_at);
alter table public.pdv_sale_clips enable row level security;
revoke all on public.pdv_sale_clips from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_sale_clips to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('pdv-sale-clips','pdv-sale-clips',false,104857600,array['video/mp4'])
on conflict(id) do nothing;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('pdv-sale-frames','pdv-sale-frames',false,524288,array['image/jpeg'])
on conflict(id) do nothing;
-- Extra fence if another feature accidentally introduces broad storage rules.
create policy pdv_sale_clips_service_only on storage.objects as restrictive
 for all to anon,authenticated using(bucket_id <> 'pdv-sale-clips')
 with check(bucket_id <> 'pdv-sale-clips');
create policy pdv_sale_frames_service_only on storage.objects as restrictive
 for all to anon,authenticated using(bucket_id <> 'pdv-sale-frames')
 with check(bucket_id <> 'pdv-sale-frames');
commit;

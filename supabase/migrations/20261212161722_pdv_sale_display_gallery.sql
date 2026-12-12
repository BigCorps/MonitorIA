begin;
set local lock_timeout='3s';
alter table public.pdv_sale_clips
 add column if not exists display_gallery jsonb,
 add column if not exists display_gallery_retry_at timestamptz not null default '-infinity';
alter table public.pdv_sale_clips add constraint pdv_sale_display_gallery_shape check (display_gallery is null or (jsonb_typeof(display_gallery)='object' and octet_length(display_gallery::text)<=2048));
create index if not exists pdv_sale_display_gallery_pending on public.pdv_sale_clips (ready_at,display_gallery_retry_at) where status='ready' and display_gallery is null and content_sha256 is not null;
comment on column public.pdv_sale_clips.display_gallery is 'Three original MP4 display frames, ordered start/middle/end, with SHA256 and offsets; independent of AI and bound to clip content SHA.';
commit;

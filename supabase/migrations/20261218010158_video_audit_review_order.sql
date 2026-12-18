-- Requires 20261218002353. Private auditor only. No public MCP or Storage grants.
begin;
alter table public.video_audit_transfers
 add column resume_from bigint not null default 0 check(resume_from>=0 and resume_from<expected_bytes),
 add column object_version text;
alter table public.video_audit_transfers add column prefix_end bigint
 generated always as (resume_from + reported_bytes) stored;

-- The original unnamed check required a whole-object transfer on every attempt.
do $$
declare old_check name;
begin
 select conname into strict old_check from pg_constraint
 where conrelid='public.video_audit_transfers'::regclass and contype='c'
   and pg_get_constraintdef(oid) like '%verified%'
   and pg_get_constraintdef(oid) like '%reported_bytes%'
   and pg_get_constraintdef(oid) like '%expected_bytes%';
 execute format('alter table public.video_audit_transfers drop constraint %I',old_check);
end $$;
alter table public.video_audit_transfers add constraint video_audit_verified_suffix
 check(outcome<>'verified' or reported_bytes is not distinct from (expected_bytes-resume_from));
create or replace function public.video_audit_ack_v1(p_digest text,p_id uuid,p_audit uuid,p_agent text,
  p_outcome text,p_bytes bigint,p_sha text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare t public.video_audit_transfers%rowtype;
begin
 select a.* into t from public.video_audit_transfers a
 join public.video_audit_scope_v1(p_digest) s on
   (s.user_id,s.client_id,s.organization_id,s.site_id,s.camera_id)=
   (a.user_id,a.client_id,a.organization_id,a.site_id,a.camera_id)
 where a.id=p_id and a.audit_id=p_audit and a.agent=p_agent for update of a;
 if not found or p_outcome is null or p_outcome not in ('verified','failed')
    or p_bytes<0 or p_bytes>(t.expected_bytes-t.resume_from)
    or (p_outcome='verified' and (p_bytes is distinct from (t.expected_bytes-t.resume_from) or p_sha is distinct from t.sha256))
    then return false; end if;
 if t.outcome<>'issued' then
   return t.outcome=p_outcome and t.reported_bytes is not distinct from p_bytes;
 end if;
 update public.video_audit_transfers set outcome=p_outcome,acknowledged_at=now(),reported_bytes=p_bytes
  where id=t.id;
 return true;
end $$;

create table public.video_audit_visual_reviews (
 audit_id uuid not null,
 agent text not null check(agent in ('codex','claude')),
 user_id uuid not null,
 client_id text not null,
 organization_id uuid not null,
 site_id uuid not null,
 camera_id uuid not null,
 bucket text not null,
 file_id uuid not null,
 binding jsonb not null,
 note_sha256 text not null check(note_sha256 ~ '^[0-9a-f]{64}$'),
 reviewed_at timestamptz not null default now(),
 primary key(audit_id,agent,user_id,client_id,organization_id,site_id,camera_id,bucket,file_id)
);
alter table public.video_audit_visual_reviews enable row level security;
revoke all on public.video_audit_visual_reviews from public,anon,authenticated,monitoria_mcp_readonly,service_role;
grant select,insert on public.video_audit_visual_reviews to service_role;

-- Keep the old projection outside the API. Only the gate below can request
-- a receipt via PostgREST. The original helper still enforces live entitlement.
create schema video_audit_internal;
revoke all on schema video_audit_internal from public,anon,authenticated,monitoria_mcp_readonly;
grant usage on schema video_audit_internal to service_role;
alter function public.video_audit_files_v1(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean)
 set schema video_audit_internal;

-- One stable snapshot for every part and the final receipt projection.
create function video_audit_internal.read_checked(
 p_digest text, p_org uuid, p_site uuid, p_camera uuid, p_kind text,
 p_from timestamptz, p_to timestamptz, p_after uuid, p_limit int,
 p_file uuid, p_event uuid, p_branch text, p_terminal text, p_sale text, p_fiscal boolean, p_legacy jsonb, p_local boolean, p_official boolean,
 p_audit uuid, p_agent text, p_note text, p_sha text
) returns table (file_id uuid, bucket text, object_name text, bytes bigint, sha text,
 valid_until timestamptz, starts_at timestamptz, ends_at timestamptz, event_id uuid,
 branch_code text, terminal_id text, sale_id text, part_index int, part_count int,
 zone_id uuid, analysis_zone_id uuid, provider text, fiscal jsonb, object_version text)
language plpgsql stable security invoker set timezone='UTC' set search_path='' as $$
declare
 g record;
 f record;
 part record;
 seen int := 0;
begin
 if p_fiscal then
   if p_audit is null or p_file is null or p_agent is null or p_agent not in ('codex','claude')
      or (p_fiscal and (p_kind is distinct from 'sale' or p_note is not null)) then return; end if;
   select * into g from public.video_audit_scope_v1(p_digest) s
    where (s.organization_id,s.site_id,s.camera_id)=(p_org,p_site,p_camera);
   if not found then return; end if;
   -- Only the blind projection here, including the current object version.
   select * into f from video_audit_internal.video_audit_files_v1(p_digest,p_org,p_site,p_camera,p_kind,
    null,null,null,1,p_file,null,null,null,null,false,p_legacy,p_local,p_official);
   if not found then return; end if;
     -- No page limit: visit each physical part, even missing or expired ones.
     for part in
       select c.part_index as idx,c.id as clip,x.file_id as live_id,x.part_count as total,
         x.zone_id as zone,x.analysis_zone_id as analysis_zone,x.provider as source,
         to_jsonb(x)-'valid_until'-'object_name'-'fiscal' as binding
       from public.pdv_sale_clips c
       left join lateral video_audit_internal.video_audit_files_v1(p_digest,p_org,p_site,p_camera,'sale',
        null,null,null,1,c.id,null,null,null,null,false,p_legacy,p_local,p_official) x on true
       where (c.organization_id,c.branch_code,c.terminal_id,c.sale_id)=(p_org,f.branch_code,f.terminal_id,f.sale_id)
       order by c.part_index
     loop
       if part.live_id is null or part.idx is distinct from seen or part.total is distinct from f.part_count
        or part.zone is distinct from f.zone_id or part.analysis_zone is distinct from f.analysis_zone_id
        or part.source is distinct from f.provider or not exists(
          select from public.video_audit_visual_reviews v where
          (v.audit_id,v.agent,v.user_id,v.client_id,v.organization_id,v.site_id,v.camera_id,v.bucket,v.file_id,v.binding)=
          (p_audit,p_agent,g.user_id,g.client_id,p_org,p_site,p_camera,f.bucket,part.clip,part.binding))
         then return; end if;
       seen:=seen+1;
     end loop;
     if seen=0 or seen is distinct from f.part_count then return; end if;
 end if;
 return query select * from video_audit_internal.video_audit_files_v1(p_digest,p_org,p_site,p_camera,p_kind,
   p_from,p_to,p_after,p_limit,p_file,p_event,p_branch,p_terminal,p_sale,p_fiscal,p_legacy,p_local,p_official);
end $$;
revoke all on function video_audit_internal.read_checked(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean,uuid,text,text,text)
 from public,anon,authenticated,monitoria_mcp_readonly;
grant execute on function video_audit_internal.read_checked(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean,uuid,text,text,text)
 to service_role;

create function public.video_audit_files_v2(
 p_digest text, p_org uuid, p_site uuid, p_camera uuid, p_kind text,
 p_from timestamptz, p_to timestamptz, p_after uuid, p_limit int,
 p_file uuid, p_event uuid, p_branch text, p_terminal text, p_sale text, p_fiscal boolean, p_legacy jsonb, p_local boolean, p_official boolean,
 p_audit uuid, p_agent text, p_note text, p_sha text
) returns table (file_id uuid, bucket text, object_name text, bytes bigint, sha text,
 valid_until timestamptz, starts_at timestamptz, ends_at timestamptz, event_id uuid,
 branch_code text, terminal_id text, sale_id text, part_index int, part_count int,
 zone_id uuid, analysis_zone_id uuid, provider text, fiscal jsonb, object_version text)
language plpgsql security invoker set timezone='UTC' set search_path='' as $$
declare
 g record;
 f record;
 current_binding jsonb;
begin
 if p_note is not null then
   if p_audit is null or p_file is null or p_agent is null or p_agent not in ('codex','claude')
      or p_fiscal is distinct from false then return; end if;
   select * into g from public.video_audit_scope_v1(p_digest) s
    where (s.organization_id,s.site_id,s.camera_id)=(p_org,p_site,p_camera);
   if not found then return; end if;
   -- Only the blind projection here, including the current object version.
   select * into f from video_audit_internal.video_audit_files_v1(p_digest,p_org,p_site,p_camera,p_kind,
    null,null,null,1,p_file,null,null,null,null,false,p_legacy,p_local,p_official);
   if not found then return; end if;
     if p_sha is distinct from f.sha or p_note !~ '^[a-f0-9]{64}$' or not exists(
       select from public.video_audit_transfers t where
       (t.audit_id,t.agent,t.user_id,t.client_id,t.organization_id,t.site_id,t.camera_id,t.bucket,t.file_id,
        t.sha256,t.expected_bytes,t.object_version)=
       (p_audit,p_agent,g.user_id,g.client_id,p_org,p_site,p_camera,f.bucket,p_file,f.sha,f.bytes,f.object_version)
       and t.outcome in ('verified','reused')
     ) then return; end if;
     current_binding := to_jsonb(f)-'valid_until'-'object_name'-'fiscal';
     insert into public.video_audit_visual_reviews(audit_id,agent,user_id,client_id,organization_id,site_id,
       camera_id,bucket,file_id,binding,note_sha256)
       values(p_audit,p_agent,g.user_id,g.client_id,p_org,p_site,p_camera,f.bucket,p_file,current_binding,p_note)
       on conflict do nothing;
     if not exists(select from public.video_audit_visual_reviews v where
       (v.audit_id,v.agent,v.user_id,v.client_id,v.organization_id,v.site_id,v.camera_id,v.bucket,v.file_id,v.binding,v.note_sha256)=
       (p_audit,p_agent,g.user_id,g.client_id,p_org,p_site,p_camera,f.bucket,p_file,current_binding,p_note))
       then return; end if;
 end if;
 return query select r.* from video_audit_internal.read_checked(p_digest,p_org,p_site,p_camera,p_kind,
   p_from,p_to,p_after,p_limit,p_file,p_event,p_branch,p_terminal,p_sale,p_fiscal,p_legacy,p_local,p_official,
   p_audit,p_agent,p_note,p_sha) r
   where p_file is null or exists(select from storage.objects o
      where o.bucket_id=r.bucket and o.name=r.object_name and o.version::text=r.object_version
      and o.metadata->>'cacheControl'='no-cache');
end $$;
revoke all on function public.video_audit_files_v2(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean,uuid,text,text,text)
 from public,anon,authenticated,monitoria_mcp_readonly;
grant execute on function public.video_audit_files_v2(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean,uuid,text,text,text)
 to service_role;
commit;

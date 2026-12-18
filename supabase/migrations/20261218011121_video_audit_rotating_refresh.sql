-- Private authorizations only. No renewal of previously granted one-hour consents.
begin;
alter table public.video_audit_sessions
 add column renewal_until timestamptz,
 add column refresh_hash text unique check(refresh_hash ~ '^[a-f0-9]{64}$'),
 add constraint video_audit_max_grant check(renewal_until<=created_at+interval '7 days');
create table public.video_audit_used_refresh (
 digest text primary key,
 session_id uuid not null references public.video_audit_sessions(id) on delete cascade,
 rotated_at timestamptz not null default now()
);
alter table public.video_audit_used_refresh enable row level security;
revoke all on public.video_audit_used_refresh from public,anon,authenticated,monitoria_mcp_readonly,service_role;
grant select,insert on public.video_audit_used_refresh to service_role;

-- Each code grants one family. Serialize refresh and revocation on that row.
-- A reused secret invalidates only its own agent / owner / consent.
create function public.video_audit_rotate_v1(p_client text,p_registration text,p_old text,p_new text,p_token text)
returns table (user_id uuid,id uuid,expires_at timestamptz,replayed boolean)
language plpgsql security invoker set search_path='' as $$
declare
 g public.video_audit_sessions%rowtype;
 deadline timestamptz;
begin
 if p_old is null or p_new is null or p_token is null or p_new=p_old
    or p_new !~ '^[a-f0-9]{64}$' or p_token !~ '^[a-f0-9]{64}$' then return; end if;
 -- The second statement also handles a competing rotation committed while waiting for the lock.
 select * into g from public.video_audit_sessions s
  where s.client_id=p_client and s.registration_hash=p_registration and s.refresh_hash=p_old for update;
 if not found then
   select s.* into g from public.video_audit_used_refresh h join public.video_audit_sessions s on s.id=h.session_id
    where h.digest=p_old and s.client_id=p_client and s.registration_hash=p_registration for update of s;
   if not found then return; end if;
 end if;
 if g.revoked_at is not null or g.renewal_until is null or g.renewal_until<=clock_timestamp() then return; end if;
 if g.refresh_hash is distinct from p_old then
   update public.video_audit_sessions s set revoked_at=clock_timestamp(),refresh_hash=null where s.id=g.id;
   return query select g.user_id,g.id,g.expires_at,true;
   return;
 end if;
 deadline:=least(g.renewal_until,clock_timestamp()+interval '1 hour');
 insert into public.video_audit_used_refresh(digest,session_id) values(p_old,g.id);
 update public.video_audit_sessions s set refresh_hash=p_new,token_hash=p_token,expires_at=deadline where s.id=g.id;
 -- Re-evaluate membership, site, pairing and entitlements, even after the access token expired.
 if not exists(select from public.video_audit_scope_v1(p_token)) then
   update public.video_audit_sessions s set revoked_at=clock_timestamp(),refresh_hash=null where s.id=g.id;
   return;
 end if;
 return query select g.user_id,g.id,deadline,false;
end $$;
revoke all on function public.video_audit_rotate_v1(text,text,text,text,text)
 from public,anon,authenticated,monitoria_mcp_readonly;
grant execute on function public.video_audit_rotate_v1(text,text,text,text,text) to service_role;
commit;

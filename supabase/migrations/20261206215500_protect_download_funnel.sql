-- Download request and first real Protect demonstration are separate events.
create table private.protect_downloads (
  id uuid primary key,
  email text not null,
  email_sha256 text not null,
  attribution jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table private.protect_downloads enable row level security;
revoke all on private.protect_downloads from public, anon, authenticated, service_role;
create index protect_downloads_email_recent_idx on private.protect_downloads(email_sha256,created_at desc);

create function public.protect_record_download(p_id uuid,p_email text,p_attribution jsonb,p_user_agent text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  normalized text:=lower(btrim(p_email));
  hashed text;
  a jsonb:=private.protect_sanitize_attribution(p_attribution);
  consent boolean;
begin
  perform private.require_monitoria_service_role();
  if p_id is null or normalized is null or length(normalized)>254 or normalized !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'invalid_download';
  end if;
  hashed:=encode(sha256(convert_to(normalized,'UTF8')),'hex');
  consent:=coalesce(a->>'consent'='granted',false);
  if consent then
    a:=a||jsonb_strip_nulls(jsonb_build_object('client_user_agent',nullif(left(p_user_agent,512),'')));
  end if;
  insert into private.protect_downloads(id,email,email_sha256,attribution)
    values(p_id,normalized,hashed,a) on conflict(id) do nothing;
  if not found then
    if not exists(select 1 from private.protect_downloads where id=p_id and email_sha256=hashed) then raise exception 'invalid_download'; end if;
    return p_id;
  end if;
  insert into public.marketing_commercial_events(event_key,event_name,source_type,source_id,measurement_consent,attributes)
    values('protect:download:'||p_id::text||':Lead','Lead','protect_downloads',p_id,consent,
      jsonb_build_object('content_category','monitoria_protect','content_name','download_protect')||
      case when consent then (a-'consent')||jsonb_build_object('em',hashed) else '{}'::jsonb end)
    on conflict(event_key) do nothing;
  return p_id;
end;
$$;
revoke all on function public.protect_record_download(uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.protect_record_download(uuid,text,jsonb,text) to service_role;

create function public.protect_download_exists(p_id uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_monitoria_service_role();
  return exists(select 1 from private.protect_downloads where id=p_id and created_at>now()-interval '24 hours');
end;
$$;
revoke all on function public.protect_download_exists(uuid) from public,anon,authenticated;
grant execute on function public.protect_download_exists(uuid) to service_role;

-- The existing demonstration ledger is populated only when the Windows demo
-- is actually authorized. No change to pairing, payments, quota or app protocol.
create function private.protect_capture_trial_conversion()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  actor uuid;
  hashed text;
  a jsonb;
  download uuid;
  consent boolean;
begin
  select o.created_by,encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex')
    into actor,hashed from public.organizations o join auth.users u on u.id=o.created_by
    where o.id=new.organization_id and u.email_confirmed_at is not null;
  if hashed is not null then
    select d.id,d.attribution into download,a from private.protect_downloads d
      where d.email_sha256=hashed and d.created_at<=new.started_at
      and d.created_at>=new.started_at-interval '90 days'
      order by d.created_at desc,d.id desc limit 1;
    if not found then
      select p.attribution into a from private.protect_onboarding_profiles p
        where p.user_id=actor and p.organization_id=new.organization_id;
    end if;
  end if;
  consent:=coalesce(a->>'consent'='granted',false) and hashed is not null;
  insert into public.marketing_commercial_events(event_key,event_name,source_type,source_id,organization_id,measurement_consent,attributes,occurred_at)
    values('protect:site:'||new.site_id::text||':StartTrial','StartTrial','protect_site_demonstrations',new.site_id,new.organization_id,consent,
      jsonb_build_object('content_category','monitoria_protect','content_name','trial_protect')||
      case when consent then (a-'consent')||jsonb_strip_nulls(jsonb_build_object('em',hashed,'download_id',download)) else '{}'::jsonb end,
      new.started_at)
    on conflict(event_key) do nothing;
  return new;
exception when others then
  -- Marketing cannot block the actual demo.
  raise warning 'protect_trial_marketing_failed SQLSTATE %',SQLSTATE;
  return new;
end;
$$;
revoke all on function private.protect_capture_trial_conversion() from public,anon,authenticated,service_role;
create trigger protect_capture_trial_conversion after insert on public.protect_site_demonstrations
for each row execute function private.protect_capture_trial_conversion();

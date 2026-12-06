-- Protect: attribution is bound to the server-verified signup nonce and workspace.
alter table private.protect_signup_requests add column if not exists attribution jsonb not null default '{}'::jsonb;
alter table private.protect_onboarding_profiles add column if not exists attribution jsonb not null default '{}'::jsonb;

create or replace function private.protect_sanitize_attribution(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case when p->>'consent' = 'granted' then
    jsonb_strip_nulls(jsonb_build_object('consent','granted',
      'utm_source',nullif(left(p->>'utm_source',120),''),
      'utm_medium',nullif(left(p->>'utm_medium',120),''),
      'utm_campaign',nullif(left(p->>'utm_campaign',160),''),
      'utm_content',nullif(left(p->>'utm_content',160),''),
      'utm_term',nullif(left(p->>'utm_term',160),''),
      'fbclid',case when p->>'fbclid' ~ '^[A-Za-z0-9_-]+ then p->>'fbclid' end,
      'fbp',case when p->>'fbp' ~ '^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]+$' and length(p->>'fbp') <= 250 then p->>'fbp' end,
      'fbc',case when p->>'fbc' ~ '^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]+$' and length(p->>'fbc') <= 550 then p->>'fbc' end))
    when p->>'consent' = 'denied' then '{"consent":"denied"}'::jsonb else '{}'::jsonb end;
$$;
revoke all on function private.protect_sanitize_attribution(jsonb) from public, anon, authenticated, service_role;

create or replace function public.protect_reserve_signup_attribution(p_email text,p_nonce uuid,p_attribution jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  perform public.protect_reserve_signup(p_email,p_nonce);
  update private.protect_signup_requests set attribution=private.protect_sanitize_attribution(p_attribution)
  where nonce=p_nonce;
end;
$$;
revoke all on function public.protect_reserve_signup_attribution(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.protect_reserve_signup_attribution(text,uuid,jsonb) to service_role;

create or replace function private.protect_capture_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
declare nonce_text text := new.raw_user_meta_data ->> 'protect_signup_nonce'; a jsonb;
begin
  if nonce_text is null or nonce_text !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return new; end if;
  delete from private.protect_signup_requests r
  where r.nonce=nonce_text::uuid and r.expires_at>now()
    and r.email_sha256=encode(sha256(convert_to(lower(new.email),'UTF8')),'hex')
  returning r.attribution into a;
  if not found then return new; end if;
  insert into private.protect_onboarding_profiles(user_id,attribution)
  values(new.id,coalesce(a,'{}'::jsonb)) on conflict do nothing;
  return new;
end;
$$;

create or replace function public.protect_begin_workspace_attributed(p_actor uuid,p_site_name text,p_expected_org uuid,p_attribution jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare a jsonb := private.protect_sanitize_attribution(p_attribution);
begin
  perform private.require_monitoria_service_role();
  insert into private.protect_onboarding_profiles(user_id,attribution) values(p_actor,a)
  on conflict(user_id) do update set attribution=case
    when a->>'consent'='denied' then a
    when a->>'consent'='granted' then
      case when protect_onboarding_profiles.attribution->>'consent'='granted'
      then protect_onboarding_profiles.attribution || a else a end
    else protect_onboarding_profiles.attribution end
  where protect_onboarding_profiles.organization_id is null;
  perform public.protect_begin_workspace(p_actor,p_site_name,p_expected_org);
end;
$$;
revoke all on function public.protect_begin_workspace_attributed(uuid,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.protect_begin_workspace_attributed(uuid,text,uuid,jsonb) to service_role;

create or replace function private.protect_capture_registration_conversion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare org public.organizations; email_hash text; attrs jsonb; consent boolean; event_uuid uuid;
begin
  if new.organization_id is null then return new; end if;
  if TG_OP='UPDATE' then if old.organization_id is not null then return new; end if; end if;
  select * into org from public.organizations o where o.id=new.organization_id and o.created_by=new.user_id and o.slug='protect-'||o.id::text;
  if not found or org.created_at < now()-interval '1 hour' then return new; end if;
  consent := coalesce(new.attribution->>'consent'='granted',false);
  if consent then
    select encode(sha256(convert_to(lower(trim(u.email)),'UTF8')),'hex') into email_hash
    from auth.users u where u.id=new.user_id and u.email_confirmed_at is not null;
  end if;
  attrs := jsonb_build_object('content_category','monitoria_protect') ||
    case when consent then (new.attribution-'consent') || jsonb_strip_nulls(jsonb_build_object('em',email_hash)) else '{}'::jsonb end;
  -- Reuse the organization transition instead of creating a second conversion.
  update public.marketing_commercial_events set
    event_key='protect:organization:'||org.id::text||':CompleteRegistration',
    source_type='protect_onboarding_profiles',measurement_consent=consent,attributes=attrs
  where event_key='organization:'||org.id::text||':CompleteRegistration'
  returning id into event_uuid;
  if event_uuid is null then
    insert into public.marketing_commercial_events(event_key,event_name,source_type,source_id,organization_id,measurement_consent,attributes,occurred_at)
    values('protect:organization:'||org.id::text||':CompleteRegistration','CompleteRegistration','protect_onboarding_profiles',org.id,org.id,consent,attrs,org.created_at)
    on conflict(event_key) do nothing returning id into event_uuid;
  end if;
  if consent and event_uuid is not null then
    insert into public.marketing_delivery_outbox(commercial_event_id,destination) values(event_uuid,'meta')
    on conflict(commercial_event_id,destination) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.protect_capture_registration_conversion() from public,anon,authenticated,service_role;
drop trigger if exists protect_capture_registration_conversion on private.protect_onboarding_profiles;
create trigger protect_capture_registration_conversion after insert or update of organization_id on private.protect_onboarding_profiles
for each row execute function private.protect_capture_registration_conversion();
 and length(p->>'fbclid') <= 512 then p->>'fbclid' end,
      'fbp',case when p->>'fbp' ~ '^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]+$' and length(p->>'fbp') <= 250 then p->>'fbp' end,
      'fbc',case when p->>'fbc' ~ '^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]+$' and length(p->>'fbc') <= 550 then p->>'fbc' end))
    when p->>'consent' = 'denied' then '{"consent":"denied"}'::jsonb else '{}'::jsonb end;
$$;
revoke all on function private.protect_sanitize_attribution(jsonb) from public, anon, authenticated, service_role;

create or replace function public.protect_reserve_signup_attribution(p_email text,p_nonce uuid,p_attribution jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  perform public.protect_reserve_signup(p_email,p_nonce);
  update private.protect_signup_requests set attribution=private.protect_sanitize_attribution(p_attribution)
  where nonce=p_nonce;
end;
$$;
revoke all on function public.protect_reserve_signup_attribution(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.protect_reserve_signup_attribution(text,uuid,jsonb) to service_role;

create or replace function private.protect_capture_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
declare nonce_text text := new.raw_user_meta_data ->> 'protect_signup_nonce'; a jsonb;
begin
  if nonce_text is null or nonce_text !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return new; end if;
  delete from private.protect_signup_requests r
  where r.nonce=nonce_text::uuid and r.expires_at>now()
    and r.email_sha256=encode(sha256(convert_to(lower(new.email),'UTF8')),'hex')
  returning r.attribution into a;
  if not found then return new; end if;
  insert into private.protect_onboarding_profiles(user_id,attribution)
  values(new.id,coalesce(a,'{}'::jsonb)) on conflict do nothing;
  return new;
end;
$$;

create or replace function public.protect_begin_workspace_attributed(p_actor uuid,p_site_name text,p_expected_org uuid,p_attribution jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare a jsonb := private.protect_sanitize_attribution(p_attribution);
begin
  perform private.require_monitoria_service_role();
  insert into private.protect_onboarding_profiles(user_id,attribution) values(p_actor,a)
  on conflict(user_id) do update set attribution=case
    when a->>'consent'='denied' then a
    when a->>'consent'='granted' then
      case when protect_onboarding_profiles.attribution->>'consent'='granted'
      then protect_onboarding_profiles.attribution || a else a end
    else protect_onboarding_profiles.attribution end
  where protect_onboarding_profiles.organization_id is null;
  perform public.protect_begin_workspace(p_actor,p_site_name,p_expected_org);
end;
$$;
revoke all on function public.protect_begin_workspace_attributed(uuid,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.protect_begin_workspace_attributed(uuid,text,uuid,jsonb) to service_role;

create or replace function private.protect_capture_registration_conversion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare org public.organizations; email_hash text; attrs jsonb; consent boolean; event_uuid uuid;
begin
  if new.organization_id is null then return new; end if;
  if TG_OP='UPDATE' then if old.organization_id is not null then return new; end if; end if;
  select * into org from public.organizations o where o.id=new.organization_id and o.created_by=new.user_id and o.slug='protect-'||o.id::text;
  if not found or org.created_at < now()-interval '1 hour' then return new; end if;
  consent := coalesce(new.attribution->>'consent'='granted',false);
  if consent then
    select encode(sha256(convert_to(lower(trim(u.email)),'UTF8')),'hex') into email_hash
    from auth.users u where u.id=new.user_id and u.email_confirmed_at is not null;
  end if;
  attrs := jsonb_build_object('content_category','monitoria_protect') ||
    case when consent then (new.attribution-'consent') || jsonb_strip_nulls(jsonb_build_object('em',email_hash)) else '{}'::jsonb end;
  -- Reuse the organization transition instead of creating a second conversion.
  update public.marketing_commercial_events set
    event_key='protect:organization:'||org.id::text||':CompleteRegistration',
    source_type='protect_onboarding_profiles',measurement_consent=consent,attributes=attrs
  where event_key='organization:'||org.id::text||':CompleteRegistration'
  returning id into event_uuid;
  if event_uuid is null then
    insert into public.marketing_commercial_events(event_key,event_name,source_type,source_id,organization_id,measurement_consent,attributes,occurred_at)
    values('protect:organization:'||org.id::text||':CompleteRegistration','CompleteRegistration','protect_onboarding_profiles',org.id,org.id,consent,attrs,org.created_at)
    on conflict(event_key) do nothing returning id into event_uuid;
  end if;
  if consent and event_uuid is not null then
    insert into public.marketing_delivery_outbox(commercial_event_id,destination) values(event_uuid,'meta')
    on conflict(commercial_event_id,destination) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.protect_capture_registration_conversion() from public,anon,authenticated,service_role;
drop trigger if exists protect_capture_registration_conversion on private.protect_onboarding_profiles;
create trigger protect_capture_registration_conversion after insert or update of organization_id on private.protect_onboarding_profiles
for each row execute function private.protect_capture_registration_conversion();

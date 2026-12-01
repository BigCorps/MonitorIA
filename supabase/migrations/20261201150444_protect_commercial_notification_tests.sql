CREATE OR REPLACE FUNCTION public.protect_queue_test(p_org uuid, p_site uuid, p_user uuid, p_channel text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_now timestamptz := clock_timestamp();
  v_phone text;
begin
  if p_channel not in ('push','whatsapp','sms') or not exists (select 1 from public.organization_members
    where organization_id = p_org and user_id = p_user)
    or not exists (select 1 from public.protect_installations where organization_id = p_org and site_id = p_site and revoked_at is null)
  then return 'unavailable'; end if;
  if not exists (select 1 from public.protect_subscriptions where organization_id = p_org and site_id = p_site and paid_until > clock_timestamp()) then
    return 'unavailable';
  end if;
  if not exists (select 1 from public.protect_notification_preferences
    where organization_id = p_org and site_id = p_site and user_id = p_user and channel = p_channel)
  then return 'consent_required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('protect-test-org:' || p_org::text, 0));
  if p_channel <> 'push' then
    select encode(sha256(convert_to(phone_e164,'UTF8')),'hex') into v_phone from public.aviso_recipient_consents
      where organization_id = p_org and user_id = p_user and channel = p_channel
        and phone_verified_at is not null and revoked_at is null order by consented_at desc limit 1;
    if not found then return 'consent_required'; end if;
    perform pg_advisory_xact_lock(hashtextextended('protect-test-phone:' || v_phone, 0));
    v_now := clock_timestamp();
    if exists (select 1 from public.protect_deliveries where occurrence_id is null and incident_id is null and channel = p_channel
      and (test_phone_hash = v_phone or (organization_id = p_org and site_id = p_site and recipient_id = p_user))
      and (created_at > v_now - interval '1 minute' or (state in ('pending','sending') and valid_until > v_now)))
    then return 'rate_limited'; end if;
  elsif exists (select 1 from public.protect_deliveries where organization_id = p_org and channel = 'push'
    and site_id = p_site and occurrence_id is null and incident_id is null and recipient_id = p_user
    and (created_at > clock_timestamp() - interval '1 minute' or (state in ('pending','sending') and valid_until > clock_timestamp())))
  then return 'rate_limited'; end if;
  insert into public.protect_deliveries (organization_id,site_id,recipient_id,channel,test_phone_hash,valid_until)
    values (p_org,p_site,p_user,p_channel,v_phone,v_now + interval '5 minutes');
  return 'queued';
end;
$function$;

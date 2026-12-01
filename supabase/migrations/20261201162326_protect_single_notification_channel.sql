CREATE OR REPLACE FUNCTION public.protect_save_notification(p_org uuid, p_site uuid, p_user uuid, p_channel text, p_enabled boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if p_channel not in ('push','sms','whatsapp') or not exists (select 1 from public.sites where organization_id = p_org and id = p_site)
    or not exists (select 1 from public.organization_members where organization_id = p_org and user_id = p_user)
  then return false; end if;
  if p_enabled then
    if p_channel <> 'push' and not exists (select 1 from public.aviso_recipient_consents
      where organization_id = p_org and user_id = p_user and channel = p_channel and phone_verified_at is not null and revoked_at is null)
    then return false; end if;
    -- Preserve consent validation before replacing the selected channel.
    perform pg_advisory_xact_lock(hashtextextended('protect-channel:' || p_org::text || ':' || p_site::text || ':' || p_user::text,0));
    delete from public.protect_notification_preferences
      where organization_id = p_org and site_id = p_site and user_id = p_user and channel <> p_channel;
    insert into public.protect_notification_preferences values (p_org, p_site, p_user, p_channel)
      on conflict do nothing;
  else
    delete from public.protect_notification_preferences
      where organization_id = p_org and site_id = p_site and user_id = p_user and channel = p_channel;
  end if;
  return true;
end;
$function$;

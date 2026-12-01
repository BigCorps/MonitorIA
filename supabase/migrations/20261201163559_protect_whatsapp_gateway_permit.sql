CREATE OR REPLACE FUNCTION public.protect_whatsapp_gateway_permit(p_org uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_delivery public.protect_deliveries%rowtype;
  v_phone text;
  v_site text;
  v_name text;
  v_kind text;
  v_authorized boolean;
  v_incident public.protect_health_incidents%rowtype;
begin
  perform private.require_monitoria_service_role();
  select * into v_delivery from public.protect_deliveries
    where id=p_id and organization_id=p_org and channel='whatsapp' and state='sending'
      and claimed_at > clock_timestamp() - interval '90 seconds';
  if not found then return null; end if;

  v_authorized := v_delivery.valid_until > clock_timestamp()
    and exists(select 1 from public.protect_notification_preferences p join public.organization_members m
      on m.organization_id = p.organization_id and m.user_id = p.user_id
      where p.organization_id = p_org and p.site_id = v_delivery.site_id and
        p.user_id = v_delivery.recipient_id and p.channel = v_delivery.channel)
    and exists(select 1 from public.protect_installations i
      where i.organization_id = p_org and i.site_id = v_delivery.site_id and i.revoked_at is null);

  if v_authorized and v_delivery.incident_id is not null then
    select h.* into v_incident from public.protect_health_incidents h
      join public.protect_installations i on i.id = h.installation_id and i.revoked_at is null
      join public.protect_subscriptions s on s.organization_id = h.organization_id and s.site_id = h.site_id
      where h.organization_id = v_delivery.organization_id and h.site_id = v_delivery.site_id
        and h.id = v_delivery.incident_id and s.paid_until > clock_timestamp()
        and ((v_delivery.incident_stage = 'interrupted' and h.ended_at is null) or
          (v_delivery.incident_stage = 'restored' and h.closure = 'restored' and not exists(
            select 1 from public.protect_health_incidents newer where newer.organization_id = p_org
              and newer.site_id = h.site_id and newer.started_at > h.started_at)));
    v_authorized := found;
    v_kind := case when v_delivery.incident_stage = 'restored' then 'restored'
      when v_incident.cause = 'network' then 'network_interrupted' else 'installation_interrupted' end;
  end if;
  if v_authorized and v_delivery.occurrence_id is not null then
    select e.kind,d.name into v_kind,v_name from public.protect_occurrences e
    join public.protect_devices d on d.organization_id = e.organization_id and d.site_id = e.site_id and d.device_id = e.device_id
    join public.protect_installations i on i.id = e.installation_id and i.id = d.installation_id and i.revoked_at is null
    join public.protect_installation_health h on h.installation_id = i.id
    join public.protect_subscriptions s on s.organization_id = e.organization_id and s.site_id = e.site_id
    where e.id = v_delivery.occurrence_id and e.organization_id = p_org and e.site_id = v_delivery.site_id
      and s.paid_until > clock_timestamp() and d.removed_at is null
      and not exists(select 1 from public.protect_health_incidents incident
        where incident.organization_id = p_org and incident.site_id = e.site_id and incident.ended_at is null)
      and d.paused_until <= extract(epoch from clock_timestamp()) and h.network = 'confirmed'
      and h.last_sync_at > clock_timestamp() - interval '90 seconds'
      and d.state = case e.kind when 'absent' then 'absent' else 'connected' end
      and not exists (select 1 from public.protect_occurrences newer
        where newer.organization_id = e.organization_id and newer.site_id = e.site_id and newer.device_id = e.device_id
          and (newer.observed_at > e.observed_at or (newer.kind = e.kind and newer.id <> e.id
            and newer.observed_at >= e.observed_at - interval '55 seconds' and newer.observed_at < e.observed_at
            and exists (select 1 from public.protect_deliveries prior
              where prior.occurrence_id = newer.id and prior.organization_id = p_org and prior.site_id = v_delivery.site_id
                and prior.channel = v_delivery.channel and prior.recipient_id = v_delivery.recipient_id
                and prior.state in ('sending','accepted','unknown')))));
    v_authorized := found;
  end if;

  v_authorized := v_authorized and exists(select 1 from public.protect_subscriptions s
    where s.organization_id=p_org and s.site_id=v_delivery.site_id and s.paid_until>clock_timestamp())
    and ((v_delivery.occurrence_id is null and v_delivery.incident_id is null)
      or v_delivery.credit_period is not null or v_delivery.credit_order_id is not null);
  if v_authorized then
    select c.phone_e164 into v_phone from public.aviso_recipient_consents c
    where c.organization_id = p_org and c.user_id = v_delivery.recipient_id and c.channel = v_delivery.channel
      and c.revoked_at is null and c.phone_verified_at is not null
      and (v_delivery.occurrence_id is not null or v_delivery.incident_id is not null or encode(sha256(convert_to(c.phone_e164,'UTF8')),'hex') = v_delivery.test_phone_hash)
    order by c.consented_at desc limit 1;
    v_authorized := found;

  end if;
  if not v_authorized then return null; end if;
  select name into v_site from public.sites where organization_id=p_org and id=v_delivery.site_id;
  if v_site is null then return null; end if;
  return jsonb_build_object('site',v_site,'device',v_name,'kind',coalesce(v_kind,'test'),'phone',v_phone);
end;
$function$;
revoke all on function public.protect_whatsapp_gateway_permit(uuid,uuid) from public,anon,authenticated;
grant execute on function public.protect_whatsapp_gateway_permit(uuid,uuid) to service_role;

-- Retoma as conversões elegíveis após o vínculo autenticado do lead à organização.
create or replace function private.marketing_promote_verified_consent()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.organization_id is null or new.measurement_consent is not true then
    return new;
  end if;
  update public.marketing_commercial_events
     set measurement_consent = true
   where organization_id = new.organization_id
     and event_name in ('CompleteRegistration','StartTrial','Purchase')
     and not measurement_consent;
  insert into public.marketing_delivery_outbox(commercial_event_id,destination)
  select e.id, 'meta'
    from public.marketing_commercial_events e
   where e.organization_id = new.organization_id
     and e.measurement_consent
     and e.event_name in ('CompleteRegistration','StartTrial','Purchase')
  on conflict (commercial_event_id,destination) do nothing;
  return new;
end;
$$;
revoke all on function private.marketing_promote_verified_consent() from public, anon, authenticated;
drop trigger if exists trg_marketing_promote_verified_consent on public.marketing_commercial_links;
create trigger trg_marketing_promote_verified_consent
after insert or update of organization_id, measurement_consent
on public.marketing_commercial_links
for each row execute function private.marketing_promote_verified_consent();

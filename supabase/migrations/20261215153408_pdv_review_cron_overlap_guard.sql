-- Extend the existing fenced lease only to the two fiscal review schedulers.
set lock_timeout='2s';
alter table public.monitoria_cron_leases drop constraint monitoria_cron_leases_name_check, add constraint monitoria_cron_leases_name_check check (name in ('event-recovery','pdv-legacy-contextual','pdv-luna-overdue'));
CREATE OR REPLACE FUNCTION public.acquire_monitoria_cron_lease(p_name text, p_lease_id uuid, p_ttl_seconds integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare v_acquired boolean;
begin
  if (p_name is null or p_name not in ('event-recovery','pdv-legacy-contextual','pdv-luna-overdue')) or p_lease_id is null
     or p_ttl_seconds is null or p_ttl_seconds not between 60 and 360 then
    return false;
  end if;

  insert into public.monitoria_cron_leases (name, lease_id, expires_at, updated_at)
    values (p_name, p_lease_id, now() + make_interval(secs => p_ttl_seconds), now())
  on conflict (name) do update
    set lease_id = excluded.lease_id,
        expires_at = excluded.expires_at,
        updated_at = now()
    where public.monitoria_cron_leases.expires_at <= now()
  returning true into v_acquired;
  return coalesce(v_acquired, false);
end;
$function$;
CREATE OR REPLACE FUNCTION public.release_monitoria_cron_lease(p_name text, p_lease_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare v_released boolean;
begin
  if (p_name is null or p_name not in ('event-recovery','pdv-legacy-contextual','pdv-luna-overdue')) or p_lease_id is null then return false; end if;
  delete from public.monitoria_cron_leases
    where name = p_name and lease_id = p_lease_id
    returning true into v_released;
  return coalesce(v_released, false);
end;
$function$;
revoke all on function public.acquire_monitoria_cron_lease(text,uuid,integer),public.release_monitoria_cron_lease(text,uuid) from public,anon,authenticated;
grant execute on function public.acquire_monitoria_cron_lease(text,uuid,integer),public.release_monitoria_cron_lease(text,uuid) to service_role;
-- FUTURE / BLOCKED. Do NOT include in an installation bundle without independent
-- operational authorization. Even approved installation does not activate any rule,
-- runtime switch, enrollment, delivery, billing or schedule.
do $$ begin
 if current_setting('monitoria.aviso_activation_approved',true) is distinct from 'true' then
  raise exception 'aviso_activation_requires_operational_approval';
 end if;
end $$;
alter table public.aviso_rules drop constraint if exists aviso_rules_status_check;
alter table public.aviso_rules add constraint aviso_rules_status_check check(status in ('draft','paused','active'));
create or replace function private.aviso_active_rule_gate() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status='active' and not coalesce((select delivery_enabled from private.aviso_runtime where singleton),false)
 then raise exception 'delivery_off'; end if;
 return new;
end $$;
drop trigger if exists aviso_active_rule_gate on public.aviso_rules;
create trigger aviso_active_rule_gate before insert or update on public.aviso_rules for each row execute function private.aviso_active_rule_gate();
revoke all on function private.aviso_active_rule_gate() from public,anon,authenticated;

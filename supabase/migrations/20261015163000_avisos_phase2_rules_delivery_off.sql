-- MonitorIA Avisos phase 2. VERSIONED ONLY: DO NOT APPLY WITHOUT SEPARATE APPROVAL.
-- Dispatch and OneSignal enrollment remain OFF. No triggers, cron or outbound communication.
create table if not exists public.aviso_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  name text not null check (length(btrim(name)) between 3 and 100),
  source_kind text not null check (source_kind in ('intelligent','operational')),
  alert_code text not null check (alert_code in (
    'restricted_access','camera_low_quality','process_incomplete','session_long',
    'object_removed','opening_late','queue_excessive',
    'camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing'
  )),
  camera_id uuid null references public.cameras(id) on delete set null,
  channel text not null check (channel in ('push','sms','whatsapp')),
  status text not null default 'draft' check (status in ('draft','paused')),
  cooldown_minutes integer not null default 30 check (cooldown_minutes between 5 and 1440),
  daily_limit integer not null default 3 check (daily_limit between 1 and 30),
  monthly_credit_limit integer not null default 10 check (monthly_credit_limit between 0 and 10000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aviso_code_kind check (
    (source_kind='intelligent' and alert_code in ('restricted_access','camera_low_quality','process_incomplete','session_long','object_removed','opening_late','queue_excessive')) or
    (source_kind='operational' and alert_code in ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing'))
  )
);
create index if not exists aviso_rules_org_idx on public.aviso_rules(organization_id, created_at desc);
create index if not exists aviso_rules_match_idx on public.aviso_rules(organization_id,source_kind,alert_code,camera_id) where status='draft';
-- Validate camera ownership both on create and changes, including when camera_id becomes NULL.
create or replace function private.check_aviso_camera_ownership()
returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='UPDATE' and
    (new.organization_id is distinct from old.organization_id or new.created_by is distinct from old.created_by)
    then raise exception 'aviso_rule_owner_immutable' using errcode='23514'; end if;
  if new.camera_id is not null and not exists (
    select 1 from public.cameras c where c.id=new.camera_id and c.organization_id=new.organization_id
  ) then raise exception 'camera_outside_organization' using errcode='23514'; end if;
  return new;
end; $$;
drop trigger if exists check_aviso_camera_ownership on public.aviso_rules;
create trigger check_aviso_camera_ownership before insert or update on public.aviso_rules
  for each row execute function private.check_aviso_camera_ownership();
revoke all on function private.check_aviso_camera_ownership() from public,anon,authenticated;
alter table public.aviso_rules enable row level security;
create policy aviso_rules_member_select on public.aviso_rules for select to authenticated
  using (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
create policy aviso_rules_admin_insert on public.aviso_rules for insert to authenticated
  with check (created_by=(select auth.uid()) and private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()));
create policy aviso_rules_admin_update on public.aviso_rules for update to authenticated
  using (private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()))
  with check (private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()));
create policy aviso_rules_admin_delete on public.aviso_rules for delete to authenticated
  using (private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()));
revoke all on public.aviso_rules from anon;
grant select,insert,update,delete on public.aviso_rules to authenticated;
-- No consumer can mark a rule active or cause a dispatch in phase 2.
create table if not exists public.aviso_dispatches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rule_id uuid references public.aviso_rules(id) on delete set null,
  source_kind text not null check(source_kind in ('intelligent','operational')),
  source_id uuid not null,
  channel text not null check(channel in ('push','sms','whatsapp')),
  status text not null default 'matched' check(status in ('matched','blocked','pending','sending','accepted','delivered','failed','manual_review','refunded')),
  recipient_user_id uuid not null references auth.users(id),
  credit_usage_event_id uuid references public.assistant_usage_events(id),
  provider_message_id text,
  reason_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aviso_dispatch_once unique(organization_id,rule_id,source_kind,source_id,channel,recipient_user_id)
);
create index if not exists aviso_dispatches_org_idx on public.aviso_dispatches(organization_id,created_at desc);
alter table public.aviso_dispatches enable row level security;
create policy aviso_dispatches_read on public.aviso_dispatches for select to authenticated
  using (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
revoke all on public.aviso_dispatches from anon,authenticated;
grant select on public.aviso_dispatches to authenticated;
-- No insert/update/delete GRANT to authenticated. Worker may later use audited server-side RPC.
create table if not exists public.aviso_push_bindings (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 app_id uuid not null,
 origin text not null check(origin in ('https://monitoria.cam','https://vip.monitoria.cam')),
 device_id uuid not null,
 subscription_id uuid not null,
 external_alias text not null,
 consent_version integer not null check(consent_version > 0),
 consented_at timestamptz not null,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 generation integer not null default 1 check(generation>0),
 last_validated_at timestamptz,
 created_at timestamptz not null default now(),
 unique(app_id,origin,subscription_id),
 unique(app_id,origin,user_id,organization_id,device_id),
 constraint aviso_push_binding_app check(
  (origin='https://monitoria.cam' and app_id='1cb0d906-83af-45b4-9763-38e4cc01cf4e'::uuid) or
  (origin='https://vip.monitoria.cam' and app_id='6857c8d2-8ed4-407c-962c-5ed295cebddd'::uuid))
);
create index if not exists aviso_push_bindings_org_idx on public.aviso_push_bindings(organization_id,user_id);
alter table public.aviso_push_bindings enable row level security;
create policy aviso_push_bindings_read_own on public.aviso_push_bindings for select to authenticated
 using (user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
revoke all on public.aviso_push_bindings from anon,authenticated;
grant select on public.aviso_push_bindings to authenticated;
-- Identity writes/revocations must use a future dedicated server workflow, not a public client.

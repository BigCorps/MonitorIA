-- MonitorIA Avisos phase 2. VERSIONED ONLY: DO NOT APPLY WITHOUT SEPARATE APPROVAL.
-- Dispatch and OneSignal enrollment remain OFF. No triggers, cron or outbound communication.
create table if not exists public.aviso_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  name text not null check (length(btrim(name)) between 3 and 100),
  source_kind text not null check (source_kind in ('intelligent','operational')),
  alert_code text not null check (alert_code in (
    'restricted_access','camera_low_quality','process_incomplete','session_long',
    'object_removed','opening_late','queue_excessive',
    'camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing'
  )),
  camera_id uuid null references public.cameras(id) on delete set null,
  camera_scope text not null default 'all' check (camera_scope in ('all','camera')),
  channel text not null check (channel in ('push','sms','whatsapp')),
  status text not null default 'draft' check (status in ('draft','paused')),
  cooldown_minutes integer not null default 30 check (cooldown_minutes between 5 and 1440),
  daily_limit integer not null default 3 check (daily_limit between 1 and 30),
  monthly_credit_limit integer not null default 10 check (monthly_credit_limit between 0 and 10000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aviso_camera_scope check (
    (camera_scope='all' and camera_id is null) or
    (camera_scope='camera' and (camera_id is not null or status='paused'))
  ),
  constraint aviso_code_kind check (
    (source_kind='intelligent' and alert_code in ('restricted_access','camera_low_quality','process_incomplete','session_long','object_removed','opening_late','queue_excessive')) or
    (source_kind='operational' and alert_code in ('camera_offline','agent_offline','storage_pressure','clip_failing','analysis_failing'))
  )
);
create unique index if not exists aviso_rules_org_id_uq on public.aviso_rules(organization_id,id);
create index if not exists aviso_rules_org_idx on public.aviso_rules(organization_id, created_at desc);
create index if not exists aviso_rules_match_idx on public.aviso_rules(organization_id,source_kind,alert_code,camera_id) where status='draft';
-- Validate camera ownership both on create and changes, including when camera_id becomes NULL.
create or replace function private.check_aviso_camera_ownership()
returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.organization_id is distinct from old.organization_id or
       (new.created_by is distinct from old.created_by and new.created_by is not null)
    then raise exception 'aviso_rule_owner_immutable' using errcode='23514'; end if;
    if old.camera_scope='camera' and old.camera_id is not null and new.camera_id is null
       and new.camera_scope='camera' then new.status:='paused'; end if;
  end if;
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
drop policy if exists aviso_rules_member_select on public.aviso_rules;
create policy aviso_rules_member_select on public.aviso_rules for select to authenticated
  using (private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
drop policy if exists aviso_rules_admin_insert on public.aviso_rules;
create policy aviso_rules_admin_insert on public.aviso_rules for insert to authenticated
  with check (created_by=(select auth.uid()) and private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()));
drop policy if exists aviso_rules_admin_update on public.aviso_rules;
create policy aviso_rules_admin_update on public.aviso_rules for update to authenticated
  using (private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()))
  with check (private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])
    and (select public.current_session_meets_mfa_policy()));
drop policy if exists aviso_rules_admin_delete on public.aviso_rules;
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
  -- Permanent rule identity: survives rule deletion to preserve deduplication.
  rule_ref_id uuid not null,
  source_kind text not null check(source_kind in ('intelligent','operational')),
  source_id uuid not null,
  channel text not null check(channel in ('push','sms','whatsapp')),
  status text not null default 'matched' check(status in ('matched','blocked','pending','sending','accepted','delivered','failed','manual_review','refunded')),
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  credit_usage_event_id uuid references public.assistant_usage_events(id),
  provider_message_id text,
  reason_code text,
  -- Outbox receipt stays unique even after a rule is deleted. No recipient secrets here.
  evidence_receipt_id uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aviso_dispatch_once unique(organization_id,rule_ref_id,source_kind,source_id,channel,recipient_user_id),
  constraint aviso_push_never_debits check(channel<>'push' or credit_usage_event_id is null),
  constraint aviso_paid_accepted_reserved check(channel='push' or status not in ('accepted','delivered') or credit_usage_event_id is not null)
);
-- Validate *both* tenant and source on enqueue; the queue is service-only,
-- and a later delivery worker must revalidate membership and consent at send time.
create or replace function private.validate_aviso_dispatch_tenant()
returns trigger language plpgsql set search_path='' as $$
declare rule_row public.aviso_rules%rowtype;
begin
  if tg_op='UPDATE' and (
    new.organization_id is distinct from old.organization_id or
    new.rule_ref_id is distinct from old.rule_ref_id or
    new.source_kind is distinct from old.source_kind or
    new.source_id is distinct from old.source_id or
    new.channel is distinct from old.channel or
    new.recipient_user_id is distinct from old.recipient_user_id or
    new.evidence_receipt_id is distinct from old.evidence_receipt_id
  ) then raise exception 'aviso_dispatch_identity_immutable' using errcode='23514'; end if;
  -- Historic receipts must survive edits to the CURRENT rule.
  if tg_op='INSERT' then
    if new.rule_id is null then raise exception 'aviso_rule_required_on_enqueue' using errcode='23514'; end if;
    select * into rule_row from public.aviso_rules where id=new.rule_id and organization_id=new.organization_id;
    if not found or new.rule_ref_id<>new.rule_id or rule_row.source_kind<>new.source_kind or rule_row.channel<>new.channel
    then raise exception 'aviso_rule_outside_organization' using errcode='23514'; end if;
  end if;
  if tg_op='INSERT' and not exists(
    select 1 from public.organization_members m where m.organization_id=new.organization_id and m.user_id=new.recipient_user_id
  ) then raise exception 'aviso_recipient_outside_organization' using errcode='23514'; end if;
  if new.credit_usage_event_id is not null and not exists(
    select 1 from public.assistant_usage_events u where u.id=new.credit_usage_event_id and u.organization_id=new.organization_id
      and u.status in ('reserved','completed')
      and u.request_key = 'aviso:' || new.id::text
  ) then raise exception 'aviso_credit_outside_organization_or_released' using errcode='23514'; end if;
  if tg_op='INSERT' and (
    (new.source_kind='intelligent' and not exists(select 1 from public.intelligent_alerts a where a.id=new.source_id and a.organization_id=new.organization_id)) or
    (new.source_kind='operational' and not exists(select 1 from public.operational_alerts a where a.id=new.source_id and a.organization_id=new.organization_id))
  ) then raise exception 'aviso_source_outside_organization' using errcode='23514'; end if;
  return new;
end; $$;
drop trigger if exists validate_aviso_dispatch_tenant on public.aviso_dispatches;
create trigger validate_aviso_dispatch_tenant before insert or update on public.aviso_dispatches
 for each row execute function private.validate_aviso_dispatch_tenant();
revoke all on function private.validate_aviso_dispatch_tenant() from public,anon,authenticated;
create unique index if not exists aviso_dispatch_unique_credit on public.aviso_dispatches(credit_usage_event_id)
  where credit_usage_event_id is not null;
create index if not exists aviso_dispatches_org_idx on public.aviso_dispatches(organization_id,created_at desc);
alter table public.aviso_dispatches enable row level security;
drop policy if exists aviso_dispatches_read on public.aviso_dispatches;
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
drop policy if exists aviso_push_bindings_read_own on public.aviso_push_bindings;
create policy aviso_push_bindings_read_own on public.aviso_push_bindings for select to authenticated
 using (user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
revoke all on public.aviso_push_bindings from anon,authenticated;
grant select on public.aviso_push_bindings to authenticated;
-- The organization-wide paid-notification budget is independent of any
-- per-rule limit. No row = zero paid notifications; no silent unlimited default.
create table if not exists public.aviso_organization_limits (
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 monthly_credit_cap integer not null default 0 check(monthly_credit_cap between 0 and 10000),
 daily_paid_message_cap integer not null default 0 check(daily_paid_message_cap between 0 and 100),
 updated_by uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
-- Organization budget cannot be reassigned by a cross-organization admin.
create or replace function private.aviso_limits_immutable_org()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.organization_id is distinct from old.organization_id
 then raise exception 'aviso_budget_owner_immutable' using errcode='23514'; end if;
 return new;
end; $$;
drop trigger if exists aviso_limits_immutable_org on public.aviso_organization_limits;
create trigger aviso_limits_immutable_org before update on public.aviso_organization_limits
 for each row execute function private.aviso_limits_immutable_org();
revoke all on function private.aviso_limits_immutable_org() from public,anon,authenticated;
alter table public.aviso_organization_limits enable row level security;
drop policy if exists aviso_limits_member_select on public.aviso_organization_limits;
create policy aviso_limits_member_select on public.aviso_organization_limits for select to authenticated
 using(private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
drop policy if exists aviso_limits_admin_insert on public.aviso_organization_limits;
create policy aviso_limits_admin_insert on public.aviso_organization_limits for insert to authenticated
 with check(updated_by=(select auth.uid()) and
 private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role]) and
 (select public.current_session_meets_mfa_policy()));
drop policy if exists aviso_limits_admin_update on public.aviso_organization_limits;
create policy aviso_limits_admin_update on public.aviso_organization_limits for update to authenticated
 using(private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role]) and
 (select public.current_session_meets_mfa_policy()))
 with check(updated_by=(select auth.uid()) and
 private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role]) and
 (select public.current_session_meets_mfa_policy()));
revoke all on public.aviso_organization_limits from anon;
grant select,insert,update on public.aviso_organization_limits to authenticated;

-- Verified recipients and channel-specific consent are never visible to the browser.
-- Only a privileged, audited backend may write or read this registry.
create table if not exists public.aviso_recipient_consents (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 channel text not null check(channel in ('sms','whatsapp')),
 phone_e164 text not null check(phone_e164 ~ '^55[1-9][0-9]{9,10}$'),
 consent_version integer not null check(consent_version > 0),
 consent_source text not null check(length(consent_source) between 4 and 100),
 consented_at timestamptz not null,
 phone_verified_at timestamptz not null,
 revoked_at timestamptz,
 created_at timestamptz not null default now(),
 unique(organization_id,user_id,channel,phone_e164)
);
create index if not exists aviso_recipient_consents_lookup_idx on public.aviso_recipient_consents(organization_id,user_id,channel) where revoked_at is null;
alter table public.aviso_recipient_consents enable row level security;
revoke all on public.aviso_recipient_consents from public,anon,authenticated;
-- No browser policies; verification/revocation require future server workflow.

-- Identity writes/revocations must use a future dedicated server workflow, not a public client.

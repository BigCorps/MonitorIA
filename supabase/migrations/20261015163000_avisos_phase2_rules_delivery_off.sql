-- MonitorIA Avisos phase 2. VERSIONED ONLY: DO NOT APPLY WITHOUT SEPARATE APPROVAL.
-- Dispatch and OneSignal enrollment remain OFF. Integrity triggers only; no cron or outbound communication.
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
       (new.created_by is distinct from old.created_by and
         (new.created_by is not null or exists(select 1 from auth.users where id=old.created_by)))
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
  organization_id uuid not null references public.organizations(id) on delete restrict,
  rule_id uuid references public.aviso_rules(id) on delete set null,
  -- Permanent rule identity: survives rule deletion to preserve deduplication.
  rule_ref_id uuid not null,
  source_kind text not null check(source_kind in ('intelligent','operational')),
  source_id uuid not null,
  channel text not null check(channel in ('push','sms','whatsapp')),
  status text not null default 'matched' check(status in ('matched','blocked','pending','sending','accepted','delivered','failed','manual_review','refunded')),
  recipient_user_id uuid references auth.users(id) on delete set null,
  -- Opaque historical identity survives account erasure; never contains contact data.
  recipient_ref_id uuid not null,
  credit_usage_event_id uuid references public.assistant_usage_events(id),
  -- Server-assigned proof that this reservation entered an uncertain send while valid.
  financial_hold_at timestamptz,
  provider_message_id text,
  reason_code text,
  -- Outbox receipt stays unique even after a rule is deleted. No recipient secrets here.
  evidence_receipt_id uuid not null default gen_random_uuid() unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aviso_dispatch_once unique(organization_id,rule_ref_id,source_kind,source_id,recipient_ref_id),
  constraint aviso_push_never_debits check(channel<>'push' or credit_usage_event_id is null),
  constraint aviso_paid_accepted_reserved check(channel='push' or status not in ('accepted','delivered') or credit_usage_event_id is not null)
);
-- No wallet or worker: these predicates only preserve existing reservation capacity.
create or replace function private.aviso_credit_is_held(p_usage_event_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.aviso_dispatches d where d.credit_usage_event_id=p_usage_event_id
  and d.financial_hold_at is not null and d.status in ('sending','manual_review'));
$$;
revoke all on function private.aviso_credit_is_held(uuid) from public,anon,authenticated;
grant execute on function private.aviso_credit_is_held(uuid) to service_role;
-- Validate *both* tenant and source on enqueue; the queue is service-only,
-- and a later delivery worker must revalidate membership and consent at send time.
create or replace function private.validate_aviso_dispatch_tenant()
returns trigger language plpgsql set search_path='' as $$
declare rule_row public.aviso_rules%rowtype;
 credit_row public.assistant_usage_events%rowtype;
 source_camera uuid; source_code text;
 allowance_row public.assistant_allowances%rowtype; purchase_row public.assistant_credit_purchases%rowtype;
 held_at timestamptz; reserved_count integer;
begin
  if tg_op='UPDATE' and (
    new.financial_hold_at is distinct from old.financial_hold_at or
    new.id is distinct from old.id or
    new.created_at is distinct from old.created_at or
    new.organization_id is distinct from old.organization_id or
    new.rule_ref_id is distinct from old.rule_ref_id or
    new.source_kind is distinct from old.source_kind or
    new.source_id is distinct from old.source_id or
    new.channel is distinct from old.channel or
    new.recipient_ref_id is distinct from old.recipient_ref_id or
    (new.recipient_user_id is distinct from old.recipient_user_id and
      (new.recipient_user_id is not null or exists(select 1 from auth.users where id=old.recipient_user_id))) or
    (new.rule_id is distinct from old.rule_id and
      (new.rule_id is not null or exists(select 1 from public.aviso_rules where id=old.rule_ref_id))) or
    (old.credit_usage_event_id is not null and new.credit_usage_event_id is distinct from old.credit_usage_event_id) or
    new.evidence_receipt_id is distinct from old.evidence_receipt_id
  ) then raise exception 'aviso_dispatch_identity_immutable' using errcode='23514'; end if;
  -- Historic receipts must survive edits to the CURRENT rule.
  if tg_op='INSERT' then
    if new.financial_hold_at is not null then raise exception 'aviso_hold_server_only' using errcode='23514'; end if;
    if new.rule_id is null then raise exception 'aviso_rule_required_on_enqueue' using errcode='23514'; end if;
    select * into rule_row from public.aviso_rules where id=new.rule_id and organization_id=new.organization_id;
    if not found or new.rule_ref_id<>new.rule_id or rule_row.source_kind<>new.source_kind or rule_row.channel<>new.channel
    then raise exception 'aviso_rule_outside_organization' using errcode='23514'; end if;
  end if;
  if tg_op='INSERT' and not exists(
    select 1 from public.organization_members m where m.organization_id=new.organization_id and m.user_id=new.recipient_user_id
  ) then raise exception 'aviso_recipient_outside_organization' using errcode='23514'; end if;
  if tg_op='INSERT' then
    -- A durable pseudonymous reference is derived from the verified account, not client input.
    if new.recipient_ref_id is null then new.recipient_ref_id:=new.recipient_user_id; end if;
    if new.recipient_ref_id is distinct from new.recipient_user_id then
      raise exception 'aviso_recipient_identity_invalid' using errcode='23514'; end if;
    if new.source_kind='intelligent' then
      select a.camera_id,a.alert_code into source_camera,source_code from public.intelligent_alerts a
        where a.id=new.source_id and a.organization_id=new.organization_id;
    else
      select a.camera_id,a.alert_code into source_camera,source_code from public.operational_alerts a
        where a.id=new.source_id and a.organization_id=new.organization_id;
    end if;
    if not found or source_code<>rule_row.alert_code or
      (rule_row.camera_scope='camera' and (rule_row.camera_id is null or source_camera is distinct from rule_row.camera_id)) or
      (source_camera is not null and not exists(select 1 from public.cameras where id=source_camera and organization_id=new.organization_id))
    then raise exception 'aviso_source_outside_rule' using errcode='23514'; end if;
  end if;
  if new.credit_usage_event_id is not null then
    select * into credit_row from public.assistant_usage_events where id=new.credit_usage_event_id for update;
    if not found or credit_row.organization_id<>new.organization_id or credit_row.request_key<>'aviso:'||new.id::text
    then raise exception 'aviso_credit_identity_invalid' using errcode='23514'; end if;
    if (tg_op='INSERT' or old.credit_usage_event_id is null) and credit_row.status not in ('reserved','completed')
    then raise exception 'aviso_credit_released' using errcode='23514'; end if;
    if new.status in ('sending','manual_review') and
       (tg_op='INSERT' or new.status is distinct from old.status) then
      if tg_op='UPDATE' and old.status in ('failed','blocked','refunded') then
        raise exception 'aviso_rejected_send_cannot_restart' using errcode='23514'; end if;
      if new.financial_hold_at is null then
        held_at:=clock_timestamp();
        if credit_row.status<>'reserved' or credit_row.reservation_expires_at is null or
           credit_row.reservation_expires_at<=held_at then
          raise exception 'aviso_reservation_not_live' using errcode='23514'; end if;
        -- Same usage -> funding lock order as complete(); expiry only reads holds.
        if credit_row.allowance_id is not null then
          select * into allowance_row from public.assistant_allowances where id=credit_row.allowance_id for update;
          -- Waiting for funding must not backdate a new send claim.
          held_at:=clock_timestamp();
          if credit_row.reservation_expires_at<=held_at then
            raise exception 'aviso_reservation_expired_during_claim' using errcode='23514'; end if;
          if not found or allowance_row.organization_id<>new.organization_id or
             allowance_row.period_start>held_at or allowance_row.period_end<=held_at or allowance_row.expires_at<=held_at
          then raise exception 'aviso_allowance_not_live' using errcode='23514'; end if;
          select count(*) into reserved_count from public.assistant_usage_events u
           where u.allowance_id=allowance_row.id and u.status='reserved' and
            (u.reservation_expires_at>now() or private.aviso_credit_is_held(u.id));
          if reserved_count>allowance_row.included_interactions-allowance_row.used_interactions then
            raise exception 'aviso_allowance_capacity_exceeded' using errcode='23514'; end if;
        elsif credit_row.purchase_id is not null then
          select * into purchase_row from public.assistant_credit_purchases where id=credit_row.purchase_id for update;
          -- Waiting for funding must not backdate a new send claim.
          held_at:=clock_timestamp();
          if credit_row.reservation_expires_at<=held_at then
            raise exception 'aviso_reservation_expired_during_claim' using errcode='23514'; end if;
          if not found or purchase_row.organization_id<>new.organization_id or purchase_row.status<>'active' or
             purchase_row.activated_at is null or purchase_row.valid_until<=held_at then
            raise exception 'aviso_purchase_not_live' using errcode='23514'; end if;
          select count(*) into reserved_count from public.assistant_usage_events u
           where u.purchase_id=purchase_row.id and u.status='reserved' and
            (u.reservation_expires_at>now() or private.aviso_credit_is_held(u.id));
          if reserved_count>purchase_row.remaining_interactions then
            raise exception 'aviso_purchase_capacity_exceeded' using errcode='23514'; end if;
        else raise exception 'aviso_paid_send_requires_funding' using errcode='23514'; end if;
        new.financial_hold_at:=held_at;
      end if;
    end if;
    if tg_op='UPDATE' and new.status='failed' and old.status in ('sending','manual_review') and credit_row.status='completed' then
      raise exception 'aviso_completed_send_requires_reconciliation' using errcode='23514'; end if;
    if new.status in ('sending','manual_review') and credit_row.status not in ('reserved','completed')
    then raise exception 'aviso_send_requires_live_credit' using errcode='23514'; end if;
    if new.status in ('accepted','delivered') and credit_row.status<>'completed'
    then raise exception 'aviso_accept_requires_completed_credit' using errcode='23514'; end if;
    if new.status='refunded' and credit_row.status<>'released'
    then raise exception 'aviso_refund_requires_released_credit' using errcode='23514'; end if;
  end if;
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

-- Selective ledger guard: existing assistant reservations are unaffected.
-- Never lock a dispatch from this trigger: dispatch validation locks the ledger
-- after its own row, so taking the inverse lock order would deadlock.
create or replace function private.guard_aviso_credit_transition()
returns trigger language plpgsql set search_path='' as $$
declare receipt public.aviso_dispatches%rowtype;
begin
 select * into receipt from public.aviso_dispatches where credit_usage_event_id=old.id;
 if not found then return new; end if;
 if new.id is distinct from old.id or new.organization_id is distinct from old.organization_id or
    new.request_key is distinct from old.request_key or
    new.allowance_id is distinct from old.allowance_id or new.purchase_id is distinct from old.purchase_id or
    new.consumption_source is distinct from old.consumption_source or
    (old.status in ('completed','released') and new.status is distinct from old.status)
 then raise exception 'aviso_credit_history_immutable' using errcode='23514'; end if;
 -- Unknown provider acknowledgement is never refunded by reservation expiry.
 if new.status='released' and receipt.status in ('sending','accepted','delivered','manual_review') then
   raise exception 'aviso_credit_reconciliation_required' using errcode='23514';
 end if;
 if new.status='completed' and old.status='reserved' and
    (receipt.financial_hold_at is null or receipt.status not in ('sending','manual_review')) then
   raise exception 'aviso_completion_requires_send_hold' using errcode='23514'; end if;
 return new;
end; $$;
drop trigger if exists guard_aviso_credit_transition on public.assistant_usage_events;
create trigger guard_aviso_credit_transition before update on public.assistant_usage_events
 for each row execute function private.guard_aviso_credit_transition();
revoke all on function private.guard_aviso_credit_transition() from public,anon,authenticated;

create or replace function private.preserve_aviso_receipt()
returns trigger language plpgsql set search_path='' as $$
begin raise exception 'aviso_history_delete_forbidden' using errcode='23514'; end; $$;
drop trigger if exists preserve_aviso_receipt on public.aviso_dispatches;
create trigger preserve_aviso_receipt before delete on public.aviso_dispatches
 for each row execute function private.preserve_aviso_receipt();
revoke all on function private.preserve_aviso_receipt() from public,anon,authenticated;

-- Consent registries are backend-only and still require real organization membership.
create or replace function private.validate_aviso_consent_membership()
returns trigger language plpgsql set search_path='' as $$
begin
 -- Losing membership must never prevent revoking an existing consent.
 if tg_op='UPDATE' and old.revoked_at is null and new.revoked_at is not null and
    (to_jsonb(new)-'revoked_at')=(to_jsonb(old)-'revoked_at') then return new; end if;
 if not exists(select 1 from public.organization_members where organization_id=new.organization_id and user_id=new.user_id)
 then raise exception 'aviso_consent_outside_organization' using errcode='23514'; end if;
 if tg_op='UPDATE' and (new.organization_id is distinct from old.organization_id or new.user_id is distinct from old.user_id)
 then raise exception 'aviso_consent_identity_immutable' using errcode='23514'; end if;
 if tg_table_name='aviso_push_bindings' then
   if new.expires_at<=new.consented_at then raise exception 'aviso_consent_expiry_invalid' using errcode='23514'; end if;
 end if;
 return new;
end; $$;
drop trigger if exists validate_aviso_consent_membership on public.aviso_push_bindings;
create trigger validate_aviso_consent_membership before insert or update on public.aviso_push_bindings
 for each row execute function private.validate_aviso_consent_membership();
drop trigger if exists validate_aviso_consent_membership on public.aviso_recipient_consents;
create trigger validate_aviso_consent_membership before insert or update on public.aviso_recipient_consents
 for each row execute function private.validate_aviso_consent_membership();
revoke all on function private.validate_aviso_consent_membership() from public,anon,authenticated;

-- Refuse to overwrite a shared contract that advanced since this review.
-- Reapplication accepts the exact corrected bodies; permissions stay unchanged.
do $preflight$
begin
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='reserve_assistant_interaction' and p.oid=to_regprocedure('private.reserve_assistant_interaction(uuid,text,uuid,uuid,uuid,jsonb)') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('b71e378c33fa90d233eccc5907eccd55','ab0205df4e7c65fe09320f8e54245c26')) then raise exception 'assistant_contract_drift:private.reserve_assistant_interaction' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='assistant_balance_snapshot' and p.oid=to_regprocedure('private.assistant_balance_snapshot(uuid)') and p.prosecdef and p.provolatile='s' and md5(p.prosrc) in ('223654649897263e00233088d826a33f','a994e94abdc1e007b450fbd1e6ec15af')) then raise exception 'assistant_contract_drift:private.assistant_balance_snapshot' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='complete_assistant_interaction' and p.oid=to_regprocedure('private.complete_assistant_interaction(uuid,uuid,text,integer,integer,numeric,jsonb)') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('b2d6e64ea4698bf676a41dbd4bc74cb2','bd9d27139dd52ab60bc2ae91fde27042')) then raise exception 'assistant_contract_drift:private.complete_assistant_interaction' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='release_assistant_interaction' and p.oid=to_regprocedure('private.release_assistant_interaction(uuid,text,jsonb)') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('d4e699e5120f06c39d41146eb55df1db','0579051fb7a8be8e4780c92a0429d243')) then raise exception 'assistant_contract_drift:private.release_assistant_interaction' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='expire_assistant_reservations' and p.oid=to_regprocedure('public.expire_assistant_reservations()') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('a5da8df21d55d8b1b71d08180a61aad6','3c75a7b966548d96f1f70c60745ac896')) then raise exception 'assistant_contract_drift:public.expire_assistant_reservations' using errcode='23514'; end if;
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='process_assistant_credit_expirations' and p.oid=to_regprocedure('public.process_assistant_credit_expirations()') and p.prosecdef and p.provolatile='v' and md5(p.prosrc) in ('9f6c927cf77bf6d1f0a263c2f788c8b8','59ed25ce487c6326e667b1f9550d1c5e')) then raise exception 'assistant_contract_drift:public.process_assistant_credit_expirations' using errcode='23514'; end if;
end; $preflight$;

-- Current shared contracts retained; only linked Avisos send holds change expiry semantics.
CREATE OR REPLACE FUNCTION private.reserve_assistant_interaction(p_organization_id uuid, p_request_key text, p_thread_id uuid DEFAULT NULL::uuid, p_message_id uuid DEFAULT NULL::uuid, p_actor_user_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_existing public.assistant_usage_events%rowtype;
  v_allowance public.assistant_allowances%rowtype;
  v_purchase public.assistant_credit_purchases%rowtype;
  v_reserved integer;
  v_usage_id uuid;
  v_enforcement boolean;
begin
  if p_request_key is null or char_length(btrim(p_request_key)) < 8 then
    raise exception 'invalid_request_key';
  end if;

  select usage_event.*
    into v_existing
  from public.assistant_usage_events usage_event
  where usage_event.organization_id = p_organization_id
    and usage_event.request_key = p_request_key;

  if found then
    return v_existing.id;
  end if;

  v_enforcement := private.assistant_commercial_enforcement_enabled(
    p_organization_id
  );

  if not v_enforcement then
    insert into public.assistant_usage_events (
      organization_id,
      request_key,
      thread_id,
      message_id,
      actor_user_id,
      status,
      consumption_source,
      reserved_at,
      reservation_expires_at,
      metadata
    )
    values (
      p_organization_id,
      p_request_key,
      p_thread_id,
      p_message_id,
      p_actor_user_id,
      'reserved',
      'legacy',
      now(),
      now() + interval '10 minutes',
      coalesce(p_metadata, '{}'::jsonb)
    )
    returning id into v_usage_id;

    return v_usage_id;
  end if;

  if not private.assistant_service_access_allowed(p_organization_id) then
    raise exception 'assistant_access_not_entitled';
  end if;

  for v_allowance in
    select allowance.*
    from public.assistant_allowances allowance
    where allowance.organization_id = p_organization_id
      and allowance.period_start <= now()
      and allowance.period_end > now()
      and allowance.expires_at > now()
      and allowance.used_interactions < allowance.included_interactions
    order by
      case allowance.source
        when 'trial' then 1
        when 'subscription' then 2
        else 3
      end,
      allowance.period_end,
      allowance.created_at
    for update
  loop
    select count(*)::integer
      into v_reserved
    from public.assistant_usage_events usage_event
    where usage_event.allowance_id = v_allowance.id
      and usage_event.status = 'reserved'
      and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id));

    if v_allowance.included_interactions
       - v_allowance.used_interactions
       - v_reserved > 0 then
      insert into public.assistant_usage_events (
        organization_id,
        allowance_id,
        request_key,
        thread_id,
        message_id,
        actor_user_id,
        status,
        consumption_source,
        reserved_at,
        reservation_expires_at,
        metadata
      )
      values (
        p_organization_id,
        v_allowance.id,
        p_request_key,
        p_thread_id,
        p_message_id,
        p_actor_user_id,
        'reserved',
        case
          when v_allowance.source = 'trial' then 'trial'
          when v_allowance.source = 'subscription' then 'subscription'
          else 'manual'
        end,
        now(),
        now() + interval '10 minutes',
        coalesce(p_metadata, '{}'::jsonb)
      )
      returning id into v_usage_id;

      return v_usage_id;
    end if;
  end loop;

  for v_purchase in
    select purchase.*
    from public.assistant_credit_purchases purchase
    where purchase.organization_id = p_organization_id
      and purchase.status = 'active'
      and purchase.activated_at is not null
      and purchase.valid_until > now()
      and purchase.remaining_interactions > 0
    order by
      purchase.valid_until,
      purchase.created_at,
      purchase.id
    for update
  loop
    select count(*)::integer
      into v_reserved
    from public.assistant_usage_events usage_event
    where usage_event.purchase_id = v_purchase.id
      and usage_event.status = 'reserved'
      and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id));

    if v_purchase.remaining_interactions - v_reserved > 0 then
      insert into public.assistant_usage_events (
        organization_id,
        purchase_id,
        request_key,
        thread_id,
        message_id,
        actor_user_id,
        status,
        consumption_source,
        reserved_at,
        reservation_expires_at,
        metadata
      )
      values (
        p_organization_id,
        v_purchase.id,
        p_request_key,
        p_thread_id,
        p_message_id,
        p_actor_user_id,
        'reserved',
        'purchase',
        now(),
        now() + interval '10 minutes',
        coalesce(p_metadata, '{}'::jsonb)
      )
      returning id into v_usage_id;

      return v_usage_id;
    end if;
  end loop;

  raise exception 'assistant_allowance_exhausted';
end;
$function$
;
CREATE OR REPLACE FUNCTION private.assistant_balance_snapshot(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_legacy boolean;
  v_service_access boolean;
  v_included_total integer := 0;
  v_included_used integer := 0;
  v_included_reserved integer := 0;
  v_included_remaining integer := 0;
  v_purchased_total integer := 0;
  v_purchased_reserved integer := 0;
  v_purchased_remaining integer := 0;
  v_next_reset timestamptz;
  v_next_purchase_expiry timestamptz;
  v_source text := 'none';
begin
  v_legacy := not private.assistant_commercial_enforcement_enabled(
    p_organization_id
  );
  v_service_access := private.assistant_service_access_allowed(
    p_organization_id
  );

  select
    coalesce(sum(allowance.included_interactions), 0)::integer,
    coalesce(sum(allowance.used_interactions), 0)::integer,
    coalesce(sum((
      select count(*)
      from public.assistant_usage_events usage_event
      where usage_event.allowance_id = allowance.id
        and usage_event.status = 'reserved'
        and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id))
    )), 0)::integer,
    min(allowance.period_end),
    coalesce((
      array_agg(
        allowance.source::text
        order by
          case allowance.source
            when 'trial' then 1
            when 'subscription' then 2
            else 3
          end,
          allowance.period_end
      )
    )[1], 'none')
  into
    v_included_total,
    v_included_used,
    v_included_reserved,
    v_next_reset,
    v_source
  from public.assistant_allowances allowance
  where allowance.organization_id = p_organization_id
    and allowance.period_start <= now()
    and allowance.period_end > now()
    and allowance.expires_at > now();

  v_included_remaining := greatest(
    v_included_total - v_included_used - v_included_reserved,
    0
  );

  select
    coalesce(sum(purchase.remaining_interactions), 0)::integer,
    coalesce(sum((
      select count(*)
      from public.assistant_usage_events usage_event
      where usage_event.purchase_id = purchase.id
        and usage_event.status = 'reserved'
        and (usage_event.reservation_expires_at > now() or private.aviso_credit_is_held(usage_event.id))
    )), 0)::integer,
    min(purchase.valid_until)
  into
    v_purchased_total,
    v_purchased_reserved,
    v_next_purchase_expiry
  from public.assistant_credit_purchases purchase
  where purchase.organization_id = p_organization_id
    and purchase.status = 'active'
    and purchase.activated_at is not null
    and purchase.valid_until > now()
    and purchase.remaining_interactions > 0;

  v_purchased_remaining := greatest(
    v_purchased_total - v_purchased_reserved,
    0
  );

  return jsonb_build_object(
    'organizationId', p_organization_id,
    'enforcementEnabled', not v_legacy,
    'serviceAccessAllowed', v_service_access,
    'blockReason', case
      when v_legacy then null
      when not v_service_access then 'subscription_or_trial_required'
      when v_included_remaining + v_purchased_remaining <= 0
        then 'assistant_allowance_exhausted'
      else null
    end,
    'accessSource', case
      when v_legacy then 'legacy'
      else v_source
    end,
    'unlimited', v_legacy,
    'accessAllowed',
      v_service_access
      and (
        v_legacy
        or v_included_remaining + v_purchased_remaining > 0
      ),
    'includedTotal', v_included_total,
    'includedUsed', v_included_used,
    'includedReserved', v_included_reserved,
    'includedRemaining', v_included_remaining,
    'purchasedRemaining', v_purchased_remaining,
    'purchasedReserved', v_purchased_reserved,
    'totalRemaining', case
      when v_legacy then null
      else v_included_remaining + v_purchased_remaining
    end,
    'nextResetAt', v_next_reset,
    'nextPurchasedExpiryAt', v_next_purchase_expiry,
    'calculatedAt', now()
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.complete_assistant_interaction(p_usage_event_id uuid, p_response_message_id uuid DEFAULT NULL::uuid, p_model text DEFAULT NULL::text, p_input_tokens integer DEFAULT 0, p_output_tokens integer DEFAULT 0, p_estimated_cost_usd numeric DEFAULT NULL::numeric, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_usage public.assistant_usage_events%rowtype;
  v_allowance public.assistant_allowances%rowtype;
  v_purchase public.assistant_credit_purchases%rowtype;
  v_balance integer;
  v_release_reason text;
  v_aviso_hold_at timestamptz;
begin
  select usage_event.*
    into v_usage
  from public.assistant_usage_events usage_event
  where usage_event.id = p_usage_event_id
  for update;

  if not found then
    raise exception 'assistant_usage_event_not_found';
  end if;

  if v_usage.status = 'completed' then
    return jsonb_build_object(
      'success', true,
      'usageEventId', v_usage.id,
      'duplicate', true,
      'balance', private.assistant_balance_snapshot(v_usage.organization_id)
    );
  end if;

  if v_usage.status <> 'reserved' then
    return jsonb_build_object(
      'success', false,
      'usageEventId', v_usage.id,
      'status', v_usage.status,
      'reason', 'assistant_reservation_not_active',
      'balance', private.assistant_balance_snapshot(v_usage.organization_id)
    );
  end if;

  -- Only an existing server-validated send hold may settle after its original expiry.
  select d.financial_hold_at into v_aviso_hold_at from public.aviso_dispatches d
   where d.credit_usage_event_id=v_usage.id and d.status in ('sending','manual_review');
  if v_usage.reservation_expires_at <= now() and v_aviso_hold_at is null then
    v_release_reason := 'reservation_expired';
  elsif v_usage.allowance_id is not null then
    select allowance.*
      into v_allowance
    from public.assistant_allowances allowance
    where allowance.id = v_usage.allowance_id
    for update;

    if not found
       or v_allowance.period_end <= coalesce(v_aviso_hold_at, now())
       or v_allowance.expires_at <= coalesce(v_aviso_hold_at, now())
       or v_allowance.used_interactions >= v_allowance.included_interactions then
      v_release_reason := 'allowance_unavailable_at_completion';
    end if;
  elsif v_usage.purchase_id is not null then
    select purchase.*
      into v_purchase
    from public.assistant_credit_purchases purchase
    where purchase.id = v_usage.purchase_id
    for update;

    if not found
       or v_purchase.status <> 'active'
       or v_purchase.valid_until <= coalesce(v_aviso_hold_at, now())
       or v_purchase.remaining_interactions <= 0 then
      v_release_reason := 'purchase_unavailable_at_completion';
    end if;
  end if;

  if v_release_reason is not null then
    update public.assistant_usage_events
    set status = 'released',
        response_message_id = coalesce(
          p_response_message_id,
          response_message_id
        ),
        model = coalesce(p_model, model),
        input_tokens = greatest(coalesce(p_input_tokens, 0), 0),
        output_tokens = greatest(coalesce(p_output_tokens, 0), 0),
        estimated_cost_usd = p_estimated_cost_usd,
        released_at = now(),
        release_reason = v_release_reason,
        reservation_expires_at = null,
        metadata = metadata || coalesce(p_metadata, '{}'::jsonb)
    where id = v_usage.id;

    if not found then raise exception 'assistant_release_not_persisted' using errcode='23514'; end if;
    return jsonb_build_object(
      'success', false,
      'usageEventId', v_usage.id,
      'status', 'released',
      'reason', v_release_reason,
      'balance', private.assistant_balance_snapshot(v_usage.organization_id)
    );
  end if;

  if v_usage.allowance_id is not null then
    update public.assistant_allowances
    set used_interactions = used_interactions + 1,
        updated_at = now()
    where id = v_allowance.id;

    if v_allowance.source = 'trial' then
      update public.trial_runs
      set interactions_used = least(
            interactions_used + 1,
            interaction_limit
          ),
          updated_at = now()
      where organization_id = v_usage.organization_id
        and status not in ('converted', 'purged');
    end if;
  elsif v_usage.purchase_id is not null then
    v_balance := v_purchase.remaining_interactions - 1;

    update public.assistant_credit_purchases
    set remaining_interactions = v_balance,
        status = case
          when v_balance = 0 then 'consumed'
          else status
        end,
        consumed_at = case
          when v_balance = 0 then now()
          else consumed_at
        end
    where id = v_purchase.id;

    insert into public.assistant_credit_ledger (
      organization_id,
      purchase_id,
      usage_event_id,
      delta_interactions,
      reason,
      balance_after
    )
    values (
      v_usage.organization_id,
      v_purchase.id,
      v_usage.id,
      -1,
      'assistant_interaction_completed',
      v_balance
    );
  end if;

  update public.assistant_usage_events
  set status = 'completed',
      response_message_id = coalesce(
        p_response_message_id,
        response_message_id
      ),
      model = coalesce(p_model, model),
      input_tokens = greatest(coalesce(p_input_tokens, 0), 0),
      output_tokens = greatest(coalesce(p_output_tokens, 0), 0),
      estimated_cost_usd = p_estimated_cost_usd,
      completed_at = now(),
      reservation_expires_at = null,
      metadata = metadata || coalesce(p_metadata, '{}'::jsonb)
  where id = v_usage.id;

  if not found then raise exception 'assistant_completion_not_persisted' using errcode='23514'; end if;
  return jsonb_build_object(
    'success', true,
    'usageEventId', v_usage.id,
    'duplicate', false,
    'balance', private.assistant_balance_snapshot(v_usage.organization_id)
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION private.release_assistant_interaction(p_usage_event_id uuid, p_reason text DEFAULT 'request_failed'::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- Serialize with send claim/completion, then inspect the committed receipt.
  perform 1 from public.assistant_usage_events where id=p_usage_event_id for update;
  if private.aviso_credit_is_held(p_usage_event_id) then return false; end if;
  update public.assistant_usage_events set status='released',released_at=now(),release_reason=left(coalesce(p_reason,'request_failed'),160),reservation_expires_at=null,metadata=metadata||coalesce(p_metadata,'{}'::jsonb)
  where id=p_usage_event_id and status='reserved';
  return found;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.expire_assistant_reservations()
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
declare v_id uuid; v_changed integer; v_released integer:=0;
begin
 perform private.require_monitoria_service_role();
 -- Lock each reservation, then re-read its hold in a fresh statement. A claim
 -- committed while this worker waited must not be released by an old snapshot.
 for v_id in select id from public.assistant_usage_events
   where status='reserved' and reservation_expires_at<=now() order by id for update
 loop
   if private.aviso_credit_is_held(v_id) then continue; end if;
   update public.assistant_usage_events set status='released',released_at=now(),
     release_reason='reservation_timeout',reservation_expires_at=null
    where id=v_id and status='reserved' and reservation_expires_at<=now();
   get diagnostics v_changed=row_count;
   v_released:=v_released+v_changed;
 end loop;
 return jsonb_build_object('success',true,'releasedReservations',v_released);
end;
$function$;

CREATE OR REPLACE FUNCTION public.process_assistant_credit_expirations()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_purchase public.assistant_credit_purchases%rowtype;
  v_expired integer:=0;
  v_consumed integer:=0;
begin
  perform private.require_monitoria_service_role();
  for v_purchase in select p.* from public.assistant_credit_purchases p where p.status='active' and p.valid_until<=now() for update
  loop
    -- Fresh check AFTER obtaining the funding lock, not a stale candidate predicate.
    -- Expired funds remain unavailable to new reservations; only the old hold can settle.
    if exists(select 1 from public.assistant_usage_events u where u.purchase_id=v_purchase.id
      and u.status='reserved' and private.aviso_credit_is_held(u.id)) then continue; end if;
    if v_purchase.remaining_interactions>0 then
      insert into public.assistant_credit_ledger(organization_id,purchase_id,delta_interactions,reason,balance_after)
      values(v_purchase.organization_id,v_purchase.id,-v_purchase.remaining_interactions,'assistant_credit_pack_expired',0);
    end if;
    update public.assistant_credit_purchases set remaining_interactions=0,status='expired',expired_at=now() where id=v_purchase.id;
    v_expired:=v_expired+1;
  end loop;
  update public.assistant_credit_purchases set status='consumed',consumed_at=coalesce(consumed_at,now()) where status='active' and remaining_interactions=0;
  get diagnostics v_consumed=row_count;
  return jsonb_build_object('success',true,'expiredPurchases',v_expired,'consumedPurchases',v_consumed);
end;
$function$
;
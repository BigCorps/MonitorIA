-- 16/10/2026: safe subphase of the reviewed Avisos OFF migrations.
-- Install dispatch history + private durable outbox + MFA-only evidence RPC.
-- Never overwrite Pesquisa IA reservation/completion/release/expiry functions.
-- No HTTP, cron, dispatch workers, wallet mutations, or delivery gate switches.
DO $block$
BEGIN
 IF to_regclass('public.aviso_rules') IS NULL OR to_regclass('public.aviso_organization_limits') IS NULL
  OR to_regclass('public.aviso_recipient_consents') IS NULL OR to_regclass('public.aviso_push_bindings') IS NULL
  OR to_regclass('public.assistant_usage_events') IS NULL OR to_regclass('public.events') IS NULL
  OR to_regprocedure('private.is_org_member(uuid)') IS NULL
  OR to_regprocedure('public.current_session_meets_mfa_policy()') IS NULL
 THEN RAISE EXCEPTION 'aviso_prerequisite_unavailable'; END IF;
 IF (SELECT count(*) FROM public.aviso_rules)>0 THEN
  RAISE EXCEPTION 'aviso_rules_nonempty_require_explicit_data_reconciliation'; END IF;
 IF COALESCE((SELECT delivery_enabled OR paid_enabled OR global_daily_limit<>0 FROM private.aviso_runtime WHERE singleton),true)
 THEN RAISE EXCEPTION 'aviso_delivery_not_off'; END IF;
END $block$;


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

-- Immutable queue identity is the existing receipt; this is scheduling metadata, not another ledger.
create table if not exists private.aviso_outbox (
 dispatch_id uuid primary key references public.aviso_dispatches(id),
 rule_revision timestamptz not null,
 source_revision timestamptz not null,
 evidence_ids uuid[] not null default '{}',
 binding_id uuid references public.aviso_push_bindings(id) on delete set null,
 binding_generation integer,
 consent_id uuid references public.aviso_recipient_consents(id) on delete set null,
 available_at timestamptz not null default now(),
 expires_at timestamptz not null,
 claim_token uuid,
 claimed_at timestamptz,
 send_started_at timestamptz,
 reconciled_at timestamptz,
 outcome text check(outcome in ('accepted','rejected','unknown','cancelled')),
 provider_receipt text
);
create index if not exists aviso_outbox_ready on private.aviso_outbox(available_at,dispatch_id) where reconciled_at is null;
create index if not exists aviso_dispatch_budget on public.aviso_dispatches(organization_id,created_at,rule_ref_id);
alter table private.aviso_outbox enable row level security;
revoke all on private.aviso_outbox from public,anon,authenticated,service_role;

-- A recipient opts in to a rule independently of who owns/administers it.
create table if not exists public.aviso_rule_recipients (
 rule_id uuid not null references public.aviso_rules(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 consented_at timestamptz not null default now(), revoked_at timestamptz,
 primary key(rule_id,user_id)
);
alter table public.aviso_rule_recipients enable row level security;
revoke all on public.aviso_rule_recipients from public,anon,authenticated;
create or replace function private.aviso_recipient_integrity() returns trigger language plpgsql set search_path='' as $$
begin
 if not exists(select 1 from public.aviso_rules where id=new.rule_id and organization_id=new.organization_id)
 or not exists(select 1 from public.organization_members where organization_id=new.organization_id and user_id=new.user_id)
 then raise exception 'recipient_context_invalid'; end if;
 if tg_op='UPDATE' and (new.rule_id,new.organization_id,new.user_id,new.consented_at) is distinct from (old.rule_id,old.organization_id,old.user_id,old.consented_at) then raise exception 'recipient_identity_immutable'; end if;
 return new;
end $$;
drop trigger if exists aviso_recipient_integrity on public.aviso_rule_recipients;
create trigger aviso_recipient_integrity before insert or update on public.aviso_rule_recipients for each row execute function private.aviso_recipient_integrity();
revoke all on function private.aviso_recipient_integrity() from public,anon,authenticated;

create or replace function private.preserve_aviso_receipt()
returns trigger language plpgsql set search_path='' as $$
begin raise exception 'aviso_history_delete_forbidden' using errcode='23514'; end; $$;
drop trigger if exists preserve_aviso_receipt on public.aviso_dispatches;
create trigger preserve_aviso_receipt before delete on public.aviso_dispatches
 for each row execute function private.preserve_aviso_receipt();
revoke all on function private.preserve_aviso_receipt() from public,anon,authenticated;
revoke all on function private.preserve_aviso_receipt() from public,anon,authenticated;

create or replace function public.aviso_evidence_receipt(p_receipt uuid,p_org uuid) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare d public.aviso_dispatches%rowtype; ids uuid[];
begin
 if auth.uid() is null or not public.current_session_meets_mfa_policy() or not private.is_org_member(p_org)
 or not exists(select 1 from auth.sessions where id=(auth.jwt()->>'session_id')::uuid and user_id=auth.uid() and (not_after is null or not_after>clock_timestamp())) then return null; end if;
 select * into d from public.aviso_dispatches where evidence_receipt_id=p_receipt and organization_id=p_org
 and recipient_user_id=auth.uid() and status in ('accepted','delivered');
 if not found then return null; end if;
 select evidence_ids into ids from private.aviso_outbox where dispatch_id=d.id;
 if ids is null then return null; end if;
 if exists(select 1 from unnest(ids) i where not exists(select 1 from public.events e where e.id=i and e.organization_id=p_org and e.deleted_at is null and e.expires_at>now())) then return null; end if;
 return jsonb_build_object('eventIds',ids,'sourceKind',d.source_kind);
end $$;
revoke all on function public.aviso_evidence_receipt(uuid,uuid) from public,anon;
grant execute on function public.aviso_evidence_receipt(uuid,uuid) to authenticated;

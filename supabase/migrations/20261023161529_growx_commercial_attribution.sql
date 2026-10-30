-- GrowX: trilha comercial auditável, sem envio externo nem mudança de preço.
-- Não executar em produção antes da aprovação do responsável.
create schema if not exists private;

alter table public.vip_lead_requests
  add column if not exists commercial_interest text not null default 'vip_project';
alter table public.vip_lead_requests
  drop constraint if exists vip_lead_requests_commercial_interest_check;
alter table public.vip_lead_requests
  add constraint vip_lead_requests_commercial_interest_check
  check (commercial_interest in ('vip_project', 'reseller', 'white_label'));
alter table public.vip_lead_requests
  drop constraint if exists vip_lead_requests_expected_camera_count_check;
alter table public.vip_lead_requests
  add constraint vip_lead_requests_expected_camera_count_check
  check (expected_camera_count between 0 and 100000
    and (commercial_interest <> 'vip_project' or expected_camera_count >= 10));
alter table public.vip_lead_requests
  drop constraint if exists vip_lead_requests_partner_project_check;
alter table public.vip_lead_requests
  add constraint vip_lead_requests_partner_project_check
  check (commercial_interest = 'vip_project' or project_kind = 'other');

alter table public.marketing_lead_qualifications
  add column if not exists measurement_consent boolean not null default false;
alter table public.marketing_lead_qualifications
  add column if not exists fbp text;
alter table public.marketing_lead_qualifications
  add column if not exists fbc text;
alter table public.marketing_lead_qualifications
  add column if not exists landing_session_id uuid;

create table if not exists public.marketing_commercial_links (
  id uuid primary key default gen_random_uuid(),
  lead_source text not null check (lead_source in ('qualification', 'vip_landing')),
  lead_id uuid not null,
  organization_id uuid references public.organizations(id) on delete set null,
  link_method text not null check (link_method in ('verified_onboarding', 'verified_manual')),
  measurement_consent boolean not null default false,
  source_attribution jsonb not null default '{}'::jsonb,
  linked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (lead_source, lead_id)
);
create index if not exists marketing_commercial_links_org_idx
  on public.marketing_commercial_links (organization_id) where organization_id is not null;

create table if not exists public.marketing_commercial_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_name text not null
    check (event_name in ('Lead','CompleteRegistration','StartTrial','InvoiceIssued','Purchase','InvoiceCancelled')),
  source_type text not null,
  source_id uuid not null,
  organization_id uuid references public.organizations(id) on delete set null,
  invoice_id uuid references public.billing_invoices(id) on delete set null,
  trial_id uuid references public.trial_runs(id) on delete set null,
  value_cents integer check (value_cents is null or value_cents >= 0),
  currency char(3) not null default 'BRL',
  payment_method text,
  measurement_consent boolean not null default false,
  attributes jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists marketing_commercial_events_org_idx
  on public.marketing_commercial_events (organization_id, occurred_at desc);
create index if not exists marketing_commercial_events_occurred_idx
  on public.marketing_commercial_events (occurred_at desc);

create table if not exists public.marketing_delivery_outbox (
  id uuid primary key default gen_random_uuid(),
  commercial_event_id uuid not null references public.marketing_commercial_events(id) on delete cascade,
  destination text not null check (destination in ('meta', 'growx_crm')),
  status text not null default 'pending' check (status in ('pending','processing','delivered','disabled','failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  delivered_at timestamptz,
  external_id text,
  last_http_status integer,
  last_error_code text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (commercial_event_id, destination)
);
create index if not exists marketing_delivery_outbox_queue_idx
  on public.marketing_delivery_outbox (destination, status, next_attempt_at);

-- CRM contratual desativado até a GrowX fornecer a plataforma, autenticação e mapeamento.
-- CAPI só é enfileirada quando o consentimento de medição foi confirmado.
create or replace function private.marketing_enqueue_deliveries()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.marketing_delivery_outbox(commercial_event_id, destination, status)
  values (new.id, 'growx_crm', 'disabled')
  on conflict (commercial_event_id, destination) do nothing;
  if new.measurement_consent and new.event_name in
    ('Lead','CompleteRegistration','StartTrial','Purchase') then
    insert into public.marketing_delivery_outbox(commercial_event_id, destination)
    values (new.id, 'meta')
    on conflict (commercial_event_id, destination) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.marketing_enqueue_deliveries() from public, anon, authenticated;
drop trigger if exists trg_marketing_enqueue_deliveries on public.marketing_commercial_events;
create trigger trg_marketing_enqueue_deliveries after insert on public.marketing_commercial_events
for each row execute function private.marketing_enqueue_deliveries();

-- Eventos criados a partir das transições persistidas, não de mensagens ou cliques no navegador.
create or replace function private.marketing_capture_commercial_transition()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_key text;
  v_name text;
  v_source_type text := TG_TABLE_NAME;
  v_source_id uuid;
  v_organization_id uuid;
  v_invoice_id uuid;
  v_trial_id uuid;
  v_value integer;
  v_method text;
  v_attrs jsonb := '{}'::jsonb;
  v_consent boolean := false;
  v_occurred timestamptz := now();
begin
  if TG_TABLE_NAME = 'marketing_lead_qualifications' then
    if TG_OP <> 'INSERT' then return new; end if;
    v_source_id := new.id;
    v_name := 'Lead';
    v_key := 'qualification:' || new.id::text || ':Lead';
    v_consent := new.measurement_consent;
    v_occurred := new.created_at;
    v_attrs := jsonb_build_object('grade',new.grade,'source',new.source,
      'utm_source',new.utm_source,'utm_medium',new.utm_medium,
      'utm_campaign',new.utm_campaign,'utm_content',new.utm_content,
      'landing_session_id',new.landing_session_id,
      'fbp',case when new.measurement_consent then new.fbp else null end,
      'fbc',case when new.measurement_consent then new.fbc else null end);
  elsif TG_TABLE_NAME = 'vip_lead_requests' then
    if TG_OP <> 'INSERT' then return new; end if;
    v_source_id := new.id;
    v_name := 'Lead';
    v_key := 'vip:' || new.id::text || ':Lead';
    v_occurred := new.created_at;
    v_attrs := jsonb_build_object('interest',new.commercial_interest,
      'source',new.source,'acquisition',new.acquisition);
  elsif TG_TABLE_NAME = 'organizations' then
    if TG_OP <> 'INSERT' then return new; end if;
    v_source_id := new.id;
    v_organization_id := new.id;
    v_name := 'CompleteRegistration';
    v_key := 'organization:' || new.id::text || ':CompleteRegistration';
    v_occurred := new.created_at;
  elsif TG_TABLE_NAME = 'trial_runs' then
    if new.status::text <> 'running'
      or (TG_OP = 'UPDATE' and old.status::text = 'running') then
      return new;
    end if;
    v_source_id := new.id;
    v_trial_id := new.id;
    v_organization_id := new.organization_id;
    v_name := 'StartTrial';
    v_key := 'trial:' || new.id::text || ':StartTrial';
    v_occurred := coalesce(new.capture_started_at, now());
  elsif TG_TABLE_NAME = 'billing_invoices' then
    if new.status::text = 'paid'
      and (TG_OP = 'INSERT' or old.status::text <> 'paid') then
      v_name := 'Purchase';
      v_key := 'invoice:' || new.id::text || ':Purchase';
      v_occurred := coalesce(new.paid_at, now());
    elsif new.status::text in ('open','pending_payment')
      and (TG_OP = 'INSERT' or old.status::text not in ('open','pending_payment')) then
      v_name := 'InvoiceIssued';
      v_key := 'invoice:' || new.id::text || ':InvoiceIssued';
      v_occurred := new.created_at;
    elsif new.status::text in ('cancelled','void')
      and (TG_OP = 'INSERT' or old.status::text not in ('cancelled','void')) then
      v_name := 'InvoiceCancelled';
      v_key := 'invoice:' || new.id::text || ':InvoiceCancelled';
    else
      return new;
    end if;
    v_source_id := new.id;
    v_invoice_id := new.id;
    v_organization_id := new.organization_id;
    v_value := new.total_cents;
    v_method := coalesce(new.metadata->>'payment_method', null);
    v_attrs := jsonb_build_object('invoice_number',new.invoice_number,
      'invoice_status',new.status::text);
  else
    return new;
  end if;

  if v_organization_id is not null then
    select coalesce(bool_or(l.measurement_consent), false)
    into v_consent
    from public.marketing_commercial_links l
    where l.organization_id = v_organization_id;
  end if;

  insert into public.marketing_commercial_events
    (event_key,event_name,source_type,source_id,organization_id,
     trial_id,invoice_id,value_cents,payment_method,measurement_consent,attributes,occurred_at)
  values (v_key,v_name,v_source_type,v_source_id,v_organization_id,
    v_trial_id,v_invoice_id,v_value,v_method,v_consent,v_attrs,v_occurred)
  on conflict (event_key) do nothing;
  return new;
end;
$$;
revoke all on function private.marketing_capture_commercial_transition() from public, anon, authenticated;

drop trigger if exists trg_commercial_qualification on public.marketing_lead_qualifications;
create trigger trg_commercial_qualification after insert on public.marketing_lead_qualifications
  for each row execute function private.marketing_capture_commercial_transition();
drop trigger if exists trg_commercial_vip_lead on public.vip_lead_requests;
create trigger trg_commercial_vip_lead after insert on public.vip_lead_requests
  for each row execute function private.marketing_capture_commercial_transition();
drop trigger if exists trg_commercial_organization on public.organizations;
create trigger trg_commercial_organization after insert on public.organizations
  for each row execute function private.marketing_capture_commercial_transition();
drop trigger if exists trg_commercial_trial on public.trial_runs;
create trigger trg_commercial_trial after insert or update of status on public.trial_runs
  for each row execute function private.marketing_capture_commercial_transition();
drop trigger if exists trg_commercial_invoice on public.billing_invoices;
create trigger trg_commercial_invoice after insert or update of status on public.billing_invoices
  for each row execute function private.marketing_capture_commercial_transition();

-- A aplicação comercial utiliza exclusivamente o cliente administrativo autorizado.
-- Nenhum papel público recebe leitura/gravação desses registros de marketing.
alter table public.marketing_commercial_links enable row level security;
alter table public.marketing_commercial_events enable row level security;
alter table public.marketing_delivery_outbox enable row level security;
revoke all on public.marketing_commercial_links from anon, authenticated;
revoke all on public.marketing_commercial_events from anon, authenticated;
revoke all on public.marketing_delivery_outbox from anon, authenticated;
grant select,insert,update,delete on public.marketing_commercial_links to service_role;
grant select,insert,update,delete on public.marketing_commercial_events to service_role;
grant select,insert,update,delete on public.marketing_delivery_outbox to service_role;

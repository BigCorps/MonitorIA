-- Preparado para aplicação posterior: não executar na produção antes de autorizar a migração.
-- Ledger imutável de fatos comerciais; a fila não implica cobrança nem atribuição à GrowX.
alter table public.marketing_lead_qualifications
 add column if not exists measurement_consent boolean not null default false;
alter table public.marketing_lead_qualifications
 add column if not exists fbp varchar(255), add column if not exists fbc varchar(255);

create table if not exists public.marketing_attribution_links (
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 lead_id uuid references public.marketing_lead_qualifications(id) on delete set null,
 vip_lead_id uuid references public.vip_lead_requests(id) on delete set null,
 source varchar(24) not null check (source in ('standard','vip')),
 measurement_consent boolean not null default false,
 linked_at timestamptz not null default now(),
 constraint marketing_attr_exactly_one_lead check (
   (lead_id is not null and vip_lead_id is null) or
   (lead_id is null and vip_lead_id is not null))
);
create index if not exists marketing_attr_lead_idx on public.marketing_attribution_links(lead_id)
 where lead_id is not null;

create table if not exists public.marketing_conversion_outbox (
 id uuid primary key default gen_random_uuid(),
 event_key text not null unique,
 event_name varchar(36) not null check(event_name in
  ('Lead','StartTrial','InvoiceIssued','Purchase','InvoiceCancelled')),
 source_kind varchar(24) not null check(source_kind in
  ('standard_lead','vip_lead','trial','invoice')),
 source_id uuid not null,
 organization_id uuid references public.organizations(id) on delete set null,
 occurred_at timestamptz not null,
 amount_cents bigint,
 payload jsonb not null default '{}'::jsonb,
 crm_status varchar(16) not null default 'pending'
  check(crm_status in ('pending','sending','sent','failed','skipped')),
 meta_status varchar(16) not null default 'pending'
  check(meta_status in ('pending','sending','sent','failed','skipped')),
 crm_attempts integer not null default 0,
 meta_attempts integer not null default 0,
 crm_claimed_at timestamptz,
 meta_claimed_at timestamptz,
 crm_sent_at timestamptz,
 meta_sent_at timestamptz,
 crm_last_error varchar(120),
 meta_last_error varchar(120),
 created_at timestamptz not null default now()
);
create index if not exists marketing_outbox_crm_due_idx
 on public.marketing_conversion_outbox(crm_status,created_at);
create index if not exists marketing_outbox_meta_due_idx
 on public.marketing_conversion_outbox(meta_status,created_at);
create index if not exists marketing_outbox_org_idx
 on public.marketing_conversion_outbox(organization_id,created_at desc);
alter table public.marketing_attribution_links enable row level security;
alter table public.marketing_conversion_outbox enable row level security;
revoke all on public.marketing_attribution_links from anon, authenticated;
revoke all on public.marketing_conversion_outbox from anon, authenticated;

-- Trigger mínimo: nunca faz HTTP, nunca transmite dados, não aumenta o tempo
-- de resposta do checkout com chamadas externas. Event key evita duplicações.
create or replace function private.monitoria_marketing_enqueue()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 v_key text; v_name text; v_kind text;
 v_source uuid; v_org uuid; v_amount bigint;
 v_occurred timestamptz; v_meta varchar(16);
begin
 if tg_table_name='marketing_lead_qualifications' then
   if tg_op<>'INSERT' then return new; end if;
   v_key:='lead:standard:'||new.id::text;
   v_name:='Lead'; v_kind:='standard_lead'; v_source:=new.id;
   v_occurred:=new.created_at;
   v_meta:=case when new.measurement_consent then 'pending' else 'skipped' end;
 elsif tg_table_name='vip_lead_requests' then
   if tg_op<>'INSERT' then return new; end if;
   v_key:='lead:vip:'||new.id::text;
   v_name:='Lead'; v_kind:='vip_lead'; v_source:=new.id;
   v_occurred:=new.created_at;
   v_meta:=case when coalesce((new.acquisition->>'measurementConsent')::boolean,false)
      then 'pending' else 'skipped' end;
 elsif tg_table_name='trial_runs' then
   if new.status::text<>'running'
      or (tg_op='UPDATE' and old.status::text='running') then return new; end if;
   v_key:='trial:'||new.id::text;
   v_name:='StartTrial'; v_kind:='trial'; v_source:=new.id;
   v_org:=new.organization_id;
   v_occurred:=coalesce(new.capture_started_at,new.updated_at);
   v_meta:='pending';
 elsif tg_table_name='billing_invoices' then
   if new.status::text in ('open','pending_payment','paid') and
      (tg_op='INSERT' or old.status::text in ('draft','void','expired')) then
      insert into public.marketing_conversion_outbox
       (event_key,event_name,source_kind,source_id,organization_id,occurred_at,amount_cents,meta_status)
      values ('invoice:issued:'||new.id,'InvoiceIssued','invoice',new.id,new.organization_id,
        new.created_at,new.total_cents,'skipped') on conflict(event_key) do nothing;
   end if;
   if new.status::text='paid' and
      (tg_op='INSERT' or old.status::text<>'paid') then
      v_key:='purchase:'||new.id::text; v_name:='Purchase';
      v_kind:='invoice'; v_source:=new.id; v_org:=new.organization_id;
      v_occurred:=coalesce(new.paid_at,new.updated_at); v_amount:=new.total_cents;
      v_meta:='pending';
   elsif new.status::text in ('cancelled','void') and
      (tg_op='INSERT' or old.status::text not in ('cancelled','void')) then
      v_key:='invoice:cancelled:'||new.id::text; v_name:='InvoiceCancelled';
      v_kind:='invoice'; v_source:=new.id; v_org:=new.organization_id;
      v_occurred:=new.updated_at; v_amount:=new.total_cents; v_meta:='skipped';
   else return new; end if;
 else return new; end if;

 insert into public.marketing_conversion_outbox
  (event_key,event_name,source_kind,source_id,organization_id,occurred_at,amount_cents,meta_status)
 values (v_key,v_name,v_kind,v_source,v_org,v_occurred,v_amount,v_meta)
 on conflict (event_key) do nothing;
 return new;
end; $$;
revoke all on function private.monitoria_marketing_enqueue() from public,anon,authenticated;
drop trigger if exists marketing_lead_event_insert on public.marketing_lead_qualifications;
create trigger marketing_lead_event_insert after insert on public.marketing_lead_qualifications
 for each row execute function private.monitoria_marketing_enqueue();
drop trigger if exists marketing_vip_lead_event_insert on public.vip_lead_requests;
create trigger marketing_vip_lead_event_insert after insert on public.vip_lead_requests
 for each row execute function private.monitoria_marketing_enqueue();
drop trigger if exists marketing_trial_event_upsert on public.trial_runs;
create trigger marketing_trial_event_upsert after insert or update of status on public.trial_runs
 for each row execute function private.monitoria_marketing_enqueue();
drop trigger if exists marketing_invoice_event_upsert on public.billing_invoices;
create trigger marketing_invoice_event_upsert after insert or update of status on public.billing_invoices
 for each row execute function private.monitoria_marketing_enqueue();

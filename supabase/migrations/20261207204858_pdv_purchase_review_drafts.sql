-- Isolated preview drafts only. No PDV mutation or existing table changes.
create table public.pdv_purchase_review_drafts (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 nfe_key text not null check (nfe_key ~ '^[0-9]{44}$'),
 payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=2000000),
 revision integer not null default 1 check(revision>0),
 created_by uuid not null,
 updated_by uuid not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(organization_id,nfe_key)
);
alter table public.pdv_purchase_review_drafts enable row level security;
revoke all on public.pdv_purchase_review_drafts from public, anon, authenticated, service_role;
grant select,insert,update on public.pdv_purchase_review_drafts to service_role;
create index pdv_purchase_review_drafts_recent_idx on public.pdv_purchase_review_drafts(organization_id,updated_at desc);

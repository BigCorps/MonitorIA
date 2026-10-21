-- Apenas preparar; NÃO aplicar no Supabase sem autorização explícita.
create table if not exists public.marketing_lead_qualifications (
 id uuid primary key default gen_random_uuid(),
 submission_id uuid not null unique,
 sales_operator_id uuid references public.sales_operators(id) on delete set null,
 lead_name varchar(120) not null,
 company_name varchar(160) not null,
 lead_email varchar(254) not null,
 whatsapp varchar(40) not null,
 answers jsonb not null,
 grade varchar(12) not null check(grade in ('hot','vip','warm','review')),
 next_action varchar(12) not null check(next_action in ('trial','vip','technical')),
 compatibility varchar(16) not null check(compatibility in ('likely','needs_review')),
 lead_status varchar(16) not null default 'new' check(lead_status in ('new','contacted','qualified','closed')),
 source varchar(40) not null default 'growx_landing',
 utm_source varchar(120),
 utm_medium varchar(120),
 utm_campaign varchar(160),
 utm_content varchar(160),
 referrer varchar(500),
 contact_consent boolean not null check(contact_consent=true),
 marketing_optin boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists marketing_leads_created_idx on public.marketing_lead_qualifications(created_at desc);
create index if not exists marketing_leads_grade_idx on public.marketing_lead_qualifications(grade,lead_status,created_at desc);
alter table public.marketing_lead_qualifications enable row level security;
revoke all on public.marketing_lead_qualifications from anon,authenticated;

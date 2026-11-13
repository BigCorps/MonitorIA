-- ROTEIRO DE ATIVAÇÃO EDITORIAL — NÃO APLICADO EM PRODUÇÃO
-- Exige aprovação separada para alteração de banco e verificação de RLS.
-- Ao ativar, transformar em migration com Supabase CLI na versão em uso.
create table public.marketing_articles (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 100),
  title text not null check (length(title) between 10 and 160),
  excerpt text not null check (length(excerpt) between 20 and 400),
  category text not null check (length(category) between 2 and 80),
  meta_title text not null check (length(meta_title) between 10 and 160),
  meta_description text not null check (length(meta_description) between 20 and 200),
  sections jsonb not null check (
    jsonb_typeof(sections) = 'array' and
    jsonb_array_length(sections) between 1 and 16
  ),
  status text not null default 'draft'
    check (status in ('draft', 'review', 'published')),
  published_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (status <> 'published' or published_at is not null)
);

create index marketing_articles_published_idx
  on public.marketing_articles (published_at desc)
  where status = 'published';

alter table public.marketing_articles enable row level security;
revoke all privileges on table public.marketing_articles from anon, authenticated;
grant select on table public.marketing_articles to anon, authenticated;
create policy "only public released marketing content"
  on public.marketing_articles
  for select
  to anon, authenticated
  using (status = 'published' and published_at <= now());

-- Não adicionar policies INSERT/UPDATE/DELETE para anon ou authenticated.
-- Escrita exclusivamente via SQL Editor/MCP autorizado, sem endpoint público.
-- Validar grants e RLS com login anônimo, autenticado e role administrativa.

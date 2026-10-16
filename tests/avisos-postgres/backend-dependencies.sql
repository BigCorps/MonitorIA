-- Synthetic dependency extension ONLY, not a production schema clone.
-- Columns used below were checked read-only against production metadata 2026-10-15.
-- Full events/auth.sessions constraints/platform triggers remain outside this fixture.
create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,not_after timestamptz,aal auth.aal_level default 'aal1');
create table public.events(id uuid primary key,organization_id uuid not null references public.organizations(id),camera_id uuid not null,expires_at timestamptz not null,deleted_at timestamptz);

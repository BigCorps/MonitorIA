-- Daily reports: independent durable state. No cron, provider call or credit mutation.
-- The snapshots are NOT exposed to authenticated clients: the report read path
-- must revalidate current camera scope, entitlement and retention before using data.
begin;
create table public.daily_report_runs (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 reference_date date not null,
 timezone text not null,
 modules text[] not null default '{}',
 snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(snapshot)='object'),
 completeness text not null check (completeness in ('partial','complete')),
 format_version integer not null default 1 check(format_version>0),
 generated_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 expires_at timestamptz not null,
 unique(organization_id,reference_date),
 unique(id,organization_id)
);
create index daily_report_runs_expiration on public.daily_report_runs(expires_at);
create table public.daily_report_preferences (
 organization_id uuid not null,
 user_id uuid not null,
 enabled boolean not null default true,
 send_at time not null default '08:00' check(extract(second from send_at)=0),
 include_empty_days boolean not null default true,
 updated_at timestamptz not null default now(),
 primary key(organization_id,user_id),
 foreign key(organization_id,user_id) references public.organization_members(organization_id,user_id) on delete cascade
);
create table public.daily_report_receipts (
 report_id uuid not null,
 organization_id uuid not null,
 user_id uuid not null,
 seen_at timestamptz,
 available_at timestamptz not null default now(),
 primary key(report_id,user_id),
 unique(report_id,organization_id,user_id),
 foreign key(report_id,organization_id) references public.daily_report_runs(id,organization_id) on delete cascade,
 foreign key(organization_id,user_id) references public.organization_members(organization_id,user_id) on delete cascade
);
create index daily_report_receipts_org_user on public.daily_report_receipts(organization_id,user_id,available_at desc);
create table public.daily_report_deliveries (
 report_id uuid not null,
 organization_id uuid not null,
 user_id uuid not null,
 idempotency_key uuid not null unique default gen_random_uuid(),
 state text not null default 'pending' check(state in ('pending','sending','accepted','rejected','unknown','cancelled')),
 origin text not null check(origin in ('https://monitoria.cam','https://vip.monitoria.cam')),
 subscription_ids uuid[] not null default '{}' check(cardinality(subscription_ids)<=2000),
 claim_token uuid,
 claimed_at timestamptz,
 provider_message_id uuid,
 attempts integer not null default 0 check(attempts between 0 and 5),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(report_id,user_id),
 foreign key(report_id,organization_id,user_id) references public.daily_report_receipts(report_id,organization_id,user_id) on delete cascade
);
create index daily_report_deliveries_pending on public.daily_report_deliveries(state,created_at) where state in ('pending','sending','unknown');
alter table public.daily_report_runs enable row level security;
alter table public.daily_report_preferences enable row level security;
alter table public.daily_report_receipts enable row level security;
alter table public.daily_report_deliveries enable row level security;
revoke all on public.daily_report_runs,public.daily_report_preferences,public.daily_report_receipts,public.daily_report_deliveries from public,anon,authenticated;
grant select,insert,update,delete on public.daily_report_runs,public.daily_report_preferences,public.daily_report_receipts,public.daily_report_deliveries to service_role;
-- Only own preferences; no raw report, receipt or delivery visibility by Data API.
grant select,insert,update on public.daily_report_preferences to authenticated;
create policy daily_report_preferences_read_own on public.daily_report_preferences
 for select to authenticated using(user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
create policy daily_report_preferences_insert_own on public.daily_report_preferences
 for insert to authenticated with check(user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
create policy daily_report_preferences_update_own on public.daily_report_preferences
 for update to authenticated using(user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()))
 with check(user_id=(select auth.uid()) and private.is_org_member(organization_id) and (select public.current_session_meets_mfa_policy()));
commit;

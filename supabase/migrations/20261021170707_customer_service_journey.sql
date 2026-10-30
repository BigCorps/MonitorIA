-- Prepared only: no provider calls, cron activation, opt-in backfill or credit changes.
alter table public.billing_invoices add column if not exists reminder_due_at timestamptz;
-- Renewal dates are the contracted cycle, never the expiry of a subsequently issued Pix.
update public.billing_invoices set reminder_due_at=case when metadata->>'renewal'='true'
 then service_period_start else due_at end where reminder_due_at is null and paid_at is null;
create function private.customer_preserve_invoice_due() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.metadata->>'renewal'='true' then new.reminder_due_at:=new.service_period_start;
 elsif new.reminder_due_at is null then new.reminder_due_at:=new.due_at; end if;
 return new;
end $$;
revoke all on function private.customer_preserve_invoice_due() from public,anon,authenticated;
create trigger customer_preserve_invoice_due before insert or update on public.billing_invoices
 for each row execute function private.customer_preserve_invoice_due();

create table public.customer_service_preferences (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 consent_id uuid references public.aviso_recipient_consents(id) on delete set null,
 billing_enabled boolean not null default false,
 deliveries_enabled boolean not null default false,
 contact_name text not null default 'responsável' check(length(contact_name) between 1 and 80),
 generation uuid not null default gen_random_uuid(),
 consented_at timestamptz not null default now(),
 primary key(organization_id,user_id)
);
create table public.customer_service_reports (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 kind text not null check(kind in ('activation','first_week')),
 payload jsonb not null check(jsonb_typeof(payload)='object'),
 period_start timestamptz,
 period_end timestamptz,
 created_at timestamptz not null default now(),
 unique(organization_id,kind), unique(id,organization_id)
);
create table public.customer_service_installations (
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 mode text not null check(mode in ('self_service','assisted')),
 completed_by uuid references auth.users(id) on delete set null,
 completed_at timestamptz,
 privacy_details jsonb not null default '{}'::jsonb check(jsonb_typeof(privacy_details)='object'),
 updated_at timestamptz not null default now()
);
create table public.customer_service_notifications (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 preference_generation uuid not null,
 kind text not null check(kind in ('activation','first_week','payment_5_days','payment_today')),
 invoice_id uuid references public.billing_invoices(id) on delete cascade,
 report_id uuid,
 due_at timestamptz,
 status text not null default 'pending' check(status in ('pending','sending','accepted','rejected','cancelled','unknown')),
 attempt_token uuid,
 provider_message_id text,
 outcome_code text,
 created_at timestamptz not null default now(),
 attempted_at timestamptz,
 settled_at timestamptz,
 foreign key(report_id,organization_id) references public.customer_service_reports(id,organization_id) on delete cascade,
 check((kind in ('activation','first_week') and report_id is not null and invoice_id is null)
 or (kind in ('payment_5_days','payment_today') and invoice_id is not null and report_id is null and due_at is not null))
);
create unique index customer_service_invoice_once on public.customer_service_notifications(invoice_id,kind,user_id) where invoice_id is not null;
create unique index customer_service_report_once on public.customer_service_notifications(report_id,kind,user_id) where report_id is not null;
create index customer_service_pending on public.customer_service_notifications(created_at,id) where status='pending';
create index customer_service_notifications_org on public.customer_service_notifications(organization_id,created_at desc);
create index customer_service_preferences_user on public.customer_service_preferences(user_id,organization_id);

alter table public.customer_service_preferences enable row level security;
alter table public.customer_service_reports enable row level security;
alter table public.customer_service_installations enable row level security;
alter table public.customer_service_notifications enable row level security;
revoke all on public.customer_service_preferences,public.customer_service_reports,public.customer_service_installations,public.customer_service_notifications from public,anon,authenticated;
grant select on public.customer_service_preferences,public.customer_service_reports,public.customer_service_installations,public.customer_service_notifications to authenticated;
grant select,insert,update,delete on public.customer_service_preferences,public.customer_service_reports,public.customer_service_installations,public.customer_service_notifications to service_role;
-- Session-aware helper is private because reading auth.sessions requires privilege.
-- It only returns an authorization boolean for the caller and never exposes session data.
create function private.customer_service_access(p_org uuid) returns boolean
 language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and public.current_session_meets_mfa_policy()
 and private.has_org_role(p_org,array['owner','admin']::public.organization_role[])
 and exists(select 1 from auth.sessions s where s.id=(auth.jwt()->>'session_id')::uuid
  and s.user_id=auth.uid() and (s.not_after is null or s.not_after>clock_timestamp()));
$$;
revoke all on function private.customer_service_access(uuid) from public,anon;
grant execute on function private.customer_service_access(uuid) to authenticated;
create policy customer_preferences_read on public.customer_service_preferences for select to authenticated
 using(user_id=(select auth.uid()) and private.customer_service_access(organization_id));
create policy customer_reports_read on public.customer_service_reports for select to authenticated
 using(private.customer_service_access(organization_id));
create policy customer_installation_read on public.customer_service_installations for select to authenticated
 using(private.customer_service_access(organization_id));
create policy customer_notifications_read on public.customer_service_notifications for select to authenticated
 using(user_id=(select auth.uid()) and private.customer_service_access(organization_id));

create function public.customer_service_set_preferences(p_org uuid,p_user uuid,p_billing boolean,p_deliveries boolean,p_name text)
 returns boolean language plpgsql security invoker set search_path='' as $$
declare c uuid;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'service_required'; end if;
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_user and role in ('owner','admin')) then raise exception 'membership_required'; end if;
 if p_billing or p_deliveries then
  select id into c from public.aviso_recipient_consents where organization_id=p_org and user_id=p_user
   and channel='whatsapp' and phone_verified_at is not null and revoked_at is null order by consented_at desc limit 1;
  if c is null then raise exception 'verified_phone_required'; end if;
 end if;
 insert into public.customer_service_preferences(organization_id,user_id,consent_id,billing_enabled,deliveries_enabled,contact_name)
 values(p_org,p_user,c,p_billing,p_deliveries,left(coalesce(nullif(trim(p_name),''),'responsável'),80))
 on conflict(organization_id,user_id) do update set consent_id=excluded.consent_id,billing_enabled=excluded.billing_enabled,
 deliveries_enabled=excluded.deliveries_enabled,contact_name=excluded.contact_name,generation=gen_random_uuid(),consented_at=clock_timestamp();
 -- Preserve never-attempted work when the user only changes their name. Re-enable
 -- only explicit preference cancellations; never resurrect a provider attempt.
 update public.customer_service_notifications n set
 preference_generation=p.generation,
 status=case when (n.invoice_id is not null and p_billing) or (n.report_id is not null and p_deliveries) then 'pending' else 'cancelled' end,
 outcome_code=case when (n.invoice_id is not null and p_billing) or (n.report_id is not null and p_deliveries) then null else 'preferences_changed' end,
 settled_at=null
 from public.customer_service_preferences p
 where n.organization_id=p_org and n.user_id=p_user and p.organization_id=p_org and p.user_id=p_user
 and n.attempted_at is null and (n.status='pending' or (n.status='cancelled' and n.outcome_code='preferences_changed'));
 return true;
end $$;

-- Only existing, payable invoices are queued. No invoice creation and no wallet entry.
create function public.customer_service_prepare_notifications(p_limit integer default 100) returns integer
 language plpgsql security invoker set search_path='' as $$
declare added integer:=0; n integer; today date:=(clock_timestamp() at time zone 'America/Sao_Paulo')::date;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'service_required'; end if;
 if p_limit<1 or p_limit>200 then raise exception 'invalid_limit'; end if;
 insert into public.customer_service_notifications(organization_id,user_id,preference_generation,kind,invoice_id,due_at)
 select i.organization_id,p.user_id,p.generation,
  case when (i.reminder_due_at at time zone 'America/Sao_Paulo')::date=today then 'payment_today' else 'payment_5_days' end,
  i.id,i.reminder_due_at
 from public.billing_invoices i join public.customer_service_preferences p on p.organization_id=i.organization_id
 where p.billing_enabled and i.status in ('open','pending_payment') and i.paid_at is null and i.total_cents>0
 and exists(select 1 from public.billing_invoice_items it where it.invoice_id=i.id and it.organization_id=i.organization_id and it.item_type in ('camera_subscription','camera_upgrade','vip_contract_base','vip_contract_excess'))
 and (i.reminder_due_at at time zone 'America/Sao_Paulo')::date in(today,today+5)
 and not exists(select 1 from public.billing_invoice_items it join public.camera_subscriptions s
   on s.camera_id=it.camera_id and s.organization_id=i.organization_id
   where it.invoice_id=i.id and s.cancel_at_period_end)
 and not exists(select 1 from public.customer_service_notifications n where n.invoice_id=i.id and n.user_id=p.user_id
  and n.kind=case when (i.reminder_due_at at time zone 'America/Sao_Paulo')::date=today then 'payment_today' else 'payment_5_days' end)
 order by i.reminder_due_at,i.id,p.user_id limit p_limit on conflict do nothing;
 get diagnostics n=row_count; added:=added+n;
 insert into public.customer_service_notifications(organization_id,user_id,preference_generation,kind,report_id)
 select r.organization_id,p.user_id,p.generation,r.kind,r.id from public.customer_service_reports r
 join public.customer_service_preferences p on p.organization_id=r.organization_id and p.deliveries_enabled
 -- Opting in does not release years of historical reports.
 where r.created_at>clock_timestamp()-interval '7 days'
 and not exists(select 1 from public.customer_service_notifications n where n.report_id=r.id and n.kind=r.kind and n.user_id=p.user_id)
 order by r.created_at,r.id,p.user_id limit p_limit on conflict do nothing;
 get diagnostics n=row_count; return added+n;
end $$;

-- The gateway calls this AFTER verifying sender, template and actual inbound window.
-- It is the last authorization check before Meta and persists the one-shot attempt.
create function public.customer_service_take(p_id uuid,p_org uuid) returns jsonb
 language plpgsql security invoker set search_path='' as $$
declare n public.customer_service_notifications%rowtype; p public.customer_service_preferences%rowtype;
 c public.aviso_recipient_consents%rowtype; i public.billing_invoices%rowtype;
 r public.customer_service_reports%rowtype; token uuid:=gen_random_uuid(); params jsonb; suffix text; orgname text;
 today date:=(clock_timestamp() at time zone 'America/Sao_Paulo')::date;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'service_required'; end if;
 select * into n from public.customer_service_notifications where id=p_id and organization_id=p_org;
 if not found or n.status<>'pending' then return null; end if;
 select * into p from public.customer_service_preferences where organization_id=n.organization_id and user_id=n.user_id for share;
 select * into n from public.customer_service_notifications where id=p_id and organization_id=p_org for update;
 if not found or n.status<>'pending' then return null; end if;
 select * into c from public.aviso_recipient_consents where id=p.consent_id and organization_id=n.organization_id and user_id=n.user_id
 and channel='whatsapp' and revoked_at is null and phone_verified_at is not null for share;
 if p.generation is distinct from n.preference_generation or c.id is null or not exists(
  select 1 from public.organization_members where organization_id=n.organization_id and user_id=n.user_id and role in ('owner','admin')) then
  update public.customer_service_notifications set status='cancelled',outcome_code='authorization_changed',settled_at=clock_timestamp() where id=n.id; return null;
 end if;
 if n.invoice_id is not null then
  select * into i from public.billing_invoices where id=n.invoice_id and organization_id=n.organization_id for share;
  if not exists(select 1 from public.billing_invoice_items it where it.invoice_id=i.id and it.organization_id=i.organization_id and it.item_type in ('camera_subscription','camera_upgrade','vip_contract_base','vip_contract_excess'))
   or not p.billing_enabled or i.id is null or i.status not in ('open','pending_payment') or i.paid_at is not null or i.total_cents<=0
   or i.reminder_due_at is distinct from n.due_at
   or (i.reminder_due_at at time zone 'America/Sao_Paulo')::date<>today+(case when n.kind='payment_5_days' then 5 else 0 end)
   or exists(select 1 from public.billing_invoice_items it join public.camera_subscriptions s on s.camera_id=it.camera_id and s.organization_id=i.organization_id
    where it.invoice_id=i.id and s.cancel_at_period_end) then
   update public.customer_service_notifications set status='cancelled',outcome_code='invoice_changed',settled_at=clock_timestamp() where id=n.id; return null;
  end if;
  params:=jsonb_build_array(p.contact_name,i.invoice_number,replace(to_char(i.total_cents/100.0,'FM999999990.00'),'.',','),to_char(i.reminder_due_at at time zone 'America/Sao_Paulo','DD/MM/YYYY'));
  suffix:='dashboard/billing?invoice='||i.id::text;
 else
  select * into r from public.customer_service_reports where id=n.report_id and organization_id=n.organization_id;
  if not p.deliveries_enabled or r.id is null or r.kind<>n.kind or r.created_at<clock_timestamp()-interval '7 days' then
   update public.customer_service_notifications set status='cancelled',outcome_code='report_unavailable',settled_at=clock_timestamp() where id=n.id; return null;
  end if;
  select name into orgname from public.organizations where id=n.organization_id;
  params:=jsonb_build_array(p.contact_name,left(orgname,100));
  if n.kind='first_week' then params:=params||jsonb_build_array(to_char(r.period_start at time zone 'America/Sao_Paulo','DD/MM/YYYY')||' a '||to_char(r.period_end at time zone 'America/Sao_Paulo','DD/MM/YYYY')); end if;
  suffix:='dashboard/entregas?report='||r.id::text;
 end if;
 update public.customer_service_notifications set status='sending',attempted_at=clock_timestamp(),attempt_token=token where id=n.id;
 return jsonb_build_object('id',n.id,'organizationId',n.organization_id,'kind',n.kind,'token',token,'phone',c.phone_e164,'parameters',params,'suffix',suffix);
end $$;

create function public.customer_service_settle(p_id uuid,p_token uuid,p_status text,p_message_id text default null) returns boolean
 language plpgsql security invoker set search_path='' as $$
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'service_required'; end if;
 if p_status not in ('accepted','rejected','unknown','cancelled') then raise exception 'invalid_status'; end if;
 update public.customer_service_notifications set status=p_status,outcome_code=case when p_status='cancelled' then 'window_changed' else outcome_code end,provider_message_id=left(p_message_id,200),settled_at=clock_timestamp()
 where id=p_id and attempt_token=p_token and status='sending';
 return found;
end $$;
revoke all on function public.customer_service_set_preferences(uuid,uuid,boolean,boolean,text),public.customer_service_prepare_notifications(integer),public.customer_service_take(uuid,uuid),public.customer_service_settle(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.customer_service_set_preferences(uuid,uuid,boolean,boolean,text),public.customer_service_prepare_notifications(integer),public.customer_service_take(uuid,uuid),public.customer_service_settle(uuid,uuid,text,text) to service_role;

alter table public.customer_service_preferences add column reports_checked_at timestamptz;
create index customer_service_report_schedule on public.customer_service_preferences(reports_checked_at nulls first) where deliveries_enabled;
-- One aggregate query avoids N provider/database calls per camera on large VIP projects.
create function public.customer_service_week_counts(p_org uuid,p_start timestamptz,p_end timestamptz) returns jsonb
 language plpgsql security invoker set search_path='' as $$
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise exception 'service_required'; end if;
 if p_end<>p_start+interval '7 days' or p_end>clock_timestamp() then raise exception 'invalid_period'; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,
 'events',(select count(*) from public.events e where e.organization_id=p_org and e.camera_id=c.id and e.started_at>=p_start and e.started_at<p_end and e.deleted_at is null and e.expires_at>clock_timestamp()),
 'sessions',(select count(*) from public.capture_sessions s where s.organization_id=p_org and s.camera_id=c.id and s.frames_observed>0 and s.started_at<p_end and (s.ended_at is null or s.ended_at>p_start)),
 'healthIncidents',(select count(*) from public.camera_health_incidents h where h.organization_id=p_org and h.camera_id=c.id and h.first_observed_at>=p_start and h.first_observed_at<p_end)) order by c.name,c.id),'[]'::jsonb)
 from public.cameras c where c.organization_id=p_org and c.source_kind='live_camera');
end $$;
revoke all on function public.customer_service_week_counts(uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.customer_service_week_counts(uuid,timestamptz,timestamptz) to service_role;
alter table public.customer_service_notifications add column next_attempt_at timestamptz not null default now();
create index customer_service_due on public.customer_service_notifications(next_attempt_at,created_at,id) where status='pending';

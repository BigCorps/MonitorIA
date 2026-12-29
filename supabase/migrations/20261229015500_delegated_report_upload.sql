-- Central de relatórios. The existing customer signature remains member-only.
-- No raw codes, cookie values, file contents or customer credentials are kept here.
set local lock_timeout = '2s';
do $version$
begin
 if (select md5(btrim(prosrc)) from pg_proc
     where oid='public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb)'::regprocedure)
     is distinct from 'ee3f4ce023ec863d6bdd21a1139da9cd' then
   raise exception 'onii_unexpected_import_version';
 end if;
end $version$;

create table public.pdv_upload_grants (
 id uuid primary key default gen_random_uuid(),
 actor_id uuid not null references auth.users(id) on delete cascade,
 code_hash text unique check(code_hash ~ '^[0-9a-f]{64}$'),
 session_hash text unique check(session_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now(),
 redeemed_at timestamptz,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 check (
   (revoked_at is not null and code_hash is null and session_hash is null) or
   (code_hash is not null and session_hash is null and redeemed_at is null
     and expires_at <= created_at + interval '11 minutes')
   or
   (code_hash is null and session_hash is not null and redeemed_at is not null
     and expires_at <= redeemed_at + interval '30 days')
 )
);
create index pdv_upload_grants_actor_idx on public.pdv_upload_grants(actor_id, expires_at desc);
alter table public.pdv_upload_grants enable row level security;
revoke all on public.pdv_upload_grants from public, anon, authenticated, service_role;
grant select,insert,update on public.pdv_upload_grants to service_role;

-- One shared importer. The fiscal loop and camera checks are unchanged from
-- 20261224125900. A delegated request locks the grant and verifies the same
-- store and configuration revision used by the server-side parser.
create function public.import_onii_daily_sales_scoped(
 p_org uuid,p_module uuid,p_user uuid,p_date date,p_rows jsonb,
 p_upload_hash text,p_store text,p_revision bigint
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.agent_pdv_modules%rowtype;
 t public.agent_pdv_terminals%rowtype;
 entry jsonb; fact jsonb; rec jsonb; sid text; old jsonb;
 anchor timestamptz; published int:=0; added int:=0; existing int:=0; unpaid int:=0; out_of_scope int:=0;
 review_enabled boolean;
 period_start timestamptz; period_end timestamptz;
 grant_id uuid;
begin
 if p_upload_hash is null then
  if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_user and role in ('owner','admin')) then raise exception 'onii_forbidden'; end if;
 else
  select id into grant_id from public.pdv_upload_grants
    where session_hash=p_upload_hash and actor_id=p_user and revoked_at is null
      and redeemed_at is not null and expires_at>clock_timestamp() for share;
  if not found then raise exception 'onii_forbidden'; end if;
 end if;
 select * into m from public.agent_pdv_modules where id=p_module and organization_id=p_org and provider='onii' and enabled and not paused and activated_at is not null and token_hash is null and config->>'kind'='onii_daily_file_v1' for update;
 if not found then raise exception 'onii_unavailable'; end if;
 if grant_id is not null and (
   p_store is null or p_revision is null or m.revision is distinct from p_revision or
   (m.config->>'exportStore') is distinct from p_store or
   exists(select 1 from public.agent_pdv_modules other
     where other.id <> m.id and other.provider='onii' and other.enabled and not other.paused
       and other.activated_at is not null and other.token_hash is null
       and other.config->>'kind'='onii_daily_file_v1'
       and lower(btrim(other.config->>'exportStore'))=lower(btrim(p_store)))
 ) then raise exception 'onii_target_changed'; end if;
 -- Optional, non-fiscal hint. Read the opt-in from the already locked module.
 review_enabled := coalesce(m.config->'oniiVisitReview' @> '{"version":1,"enabled":true}'::jsonb, false);
 if (select count(*) from public.agent_pdv_terminals where module_id=m.id)<>1 then raise exception 'onii_binding_invalid'; end if;
 select * into t from public.agent_pdv_terminals where module_id=m.id;
 select e.period_starts_at,e.period_ends_at into period_start,period_end
 from public.cameras c join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=p_org
 join public.camera_zones z on z.id=t.zone_id and z.organization_id=p_org and z.zone_type='service'
 join public.camera_profiles cp on cp.id=z.camera_profile_id and cp.camera_id=c.id and cp.organization_id=p_org and cp.is_active
 join public.agent_cameras ac on ac.camera_id=c.id and ac.agent_id=m.agent_id and ac.enabled
 join public.agents a on a.id=ac.agent_id and a.organization_id=p_org and a.site_id=m.site_id and a.status<>'disabled'
 where c.id=t.camera_id and c.organization_id=p_org and c.site_id=m.site_id and c.pairing_status='paired'
 and e.monitoring_allowed and e.plan_code='intensive' and e.clip_enabled;
 if not found or period_start is null or period_end is null then raise exception 'onii_binding_unavailable'; end if;
 if exists(select 1 from public.agent_pdv_terminals ot join public.agent_pdv_modules om on om.id=ot.module_id where ot.camera_id=t.camera_id and om.id<>m.id and om.enabled and om.activated_at is not null) then raise exception 'onii_competing_binding'; end if;
 if exists(select 1 from public.pdv_legal_camera_bindings b where b.organization_id=p_org and b.camera_id=t.camera_id ) then raise exception 'onii_competing_binding'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 10000 or p_date is null or p_date >= (now() at time zone 'America/Sao_Paulo')::date then raise exception 'onii_invalid_day'; end if;
 if (select count(distinct x->'fact'->>'sourceSaleId') from jsonb_array_elements(p_rows) x)<>jsonb_array_length(p_rows) then raise exception 'onii_duplicate_id'; end if;
 if exists(select 1 from public.onii_daily_facts f where f.module_id=m.id and f.local_date=p_date and not exists(select 1 from jsonb_array_elements(p_rows) x where x->'fact'->>'sourceSaleId'=f.sale_id)) then raise exception 'onii_snapshot_missing'; end if;
 for entry in select value from jsonb_array_elements(p_rows) loop
  fact:=entry->'fact'; rec:=entry->'receipt'; sid:=fact->>'sourceSaleId'; anchor:=(fact->>'sourceTransactionAt')::timestamptz;
  if sid is null or sid !~ '^[a-fA-F0-9]{24}$' or anchor is null or (anchor at time zone 'America/Sao_Paulo')::date<>p_date
   or jsonb_typeof(fact) is distinct from 'object' or jsonb_typeof(fact->'status') is distinct from 'string'
   or char_length(fact->>'status') not between 1 and 80 or btrim(fact->>'status')<>fact->>'status'
   or (fact->>'status') ~ '[[:cntrl:]]' then raise exception 'onii_invalid_fact'; end if;
  select f.fact into old from public.onii_daily_facts f where f.module_id=m.id and f.sale_id=sid;
  if found then
   if old<>fact then raise exception 'onii_snapshot_conflict'; end if;
   existing:=existing+1;
  else
   -- First accepted snapshot only. Replays never overwrite a channel or
   -- change fiscal equality. An old caller or missing hint remains unclassified.
   insert into public.onii_daily_facts(module_id,local_date,sale_id,fact,review_channel)
   values(m.id,p_date,sid,fact,case when review_enabled and entry->>'reviewChannel' in ('tef','ecommerce','unknown')
     then entry->>'reviewChannel' end);
   added:=added+1;
  end if;
  if fact->>'status'<>'Sucesso' then
   if rec is distinct from 'null'::jsonb or fact->'paidCents' is distinct from 'null'::jsonb
     or fact->'paidQuantityMilli' is distinct from 'null'::jsonb or fact->'paymentMethod' is distinct from 'null'::jsonb
     then raise exception 'onii_unpaid_receipt'; end if;
   unpaid:=unpaid+1; continue;
  end if;
  if anchor<greatest(m.activated_at,m.sales_visible_from) or not (
    (anchor>=period_start and anchor<period_end)
    or coalesce((anchor>=(m.config->>'courtesyStart')::timestamptz and anchor<(m.config->>'courtesyEnd')::timestamptz),false)
    or exists(select 1 from public.billing_invoice_items i join public.billing_invoices b on b.id=i.invoice_id and b.organization_id=i.organization_id
     where i.organization_id=p_org and i.camera_id=t.camera_id and i.plan_code='intensive' and b.status='paid' and b.paid_at is not null
       and anchor>=i.service_start and anchor<i.service_end)
   ) then out_of_scope:=out_of_scope+1; continue; end if;
  if (rec->>'source',rec->>'saleId',rec->>'terminalId',rec->>'branchCode',rec->>'sourceTransactionAt',rec->>'timestampKind',rec->>'hasPaymentRecord')
   is distinct from ('onii',sid,t.terminal_id,m.branch_code,fact->>'sourceTransactionAt','transaction_reported_gmt_minus_3','true') or jsonb_typeof(rec) is distinct from 'object' or rec->'receivedAt' is distinct from 'null'::jsonb or rec->'openedAt' is distinct from 'null'::jsonb or rec->>'isReversed' is distinct from 'false' then raise exception 'onii_invalid_receipt'; end if;
  if exists(select 1 from public.agent_pdv_receipts r where r.module_id=m.id and r.sale_id=sid and (r.receipt<>rec or r.sale_received_at<>anchor)) then raise exception 'onii_receipt_conflict'; end if;
  insert into public.agent_pdv_receipts(module_id,sale_id,terminal_id,revision,receipt,sale_received_at)
   values(m.id,sid,t.terminal_id,1,rec,anchor) on conflict(module_id,sale_id) do nothing;
  if found then published:=published+1; end if;
 end loop;
 if grant_id is not null then
  insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
    values(p_org,p_user,'pdv.delegated_upload','agent_pdv_module',p_module::text,
      jsonb_build_object('grantId',grant_id,'date',p_date,'added',added,'published',published,'existing',existing));
 end if;
 return jsonb_build_object('added',added,'existing',existing,'published',published,'unpaid',unpaid,'outsideScope',out_of_scope);
end $$;
revoke all on function public.import_onii_daily_sales_scoped(uuid,uuid,uuid,date,jsonb,text,text,bigint) from public,anon,authenticated;
grant execute on function public.import_onii_daily_sales_scoped(uuid,uuid,uuid,date,jsonb,text,text,bigint) to service_role;

create or replace function public.import_onii_daily_sales(p_org uuid,p_module uuid,p_user uuid,p_date date,p_rows jsonb)
returns jsonb language sql security invoker set search_path='' as $$
 select public.import_onii_daily_sales_scoped(p_org,p_module,p_user,p_date,p_rows,null,null,null);
$$;
revoke all on function public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb) from public,anon,authenticated;
grant execute on function public.import_onii_daily_sales(uuid,uuid,uuid,date,jsonb) to service_role;

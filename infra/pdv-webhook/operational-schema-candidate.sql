-- CANDIDATE SCHEMA: do not apply to production before isolated tests and review.
-- Separate operational credentials/ledger. No migration or activation of sandbox data.
begin;
create table public.pdv_webhook_integrations_v1 (
 id uuid primary key default gen_random_uuid(),
 module_id uuid not null,
 terminal_id text not null,
 token_hash text not null unique check(token_hash ~ '^[0-9a-f]{64}$'),
 enabled boolean not null default false,
 projection_enabled boolean not null default false,
 expires_at timestamptz not null,
 rate_window timestamptz not null default now(),
 rate_count integer not null default 0 check(rate_count>=0),
 unique(module_id,terminal_id),
 foreign key(module_id,terminal_id) references public.agent_pdv_terminals(module_id,terminal_id) on delete restrict
);
create table public.pdv_webhook_events_v1 (
 integration_id uuid not null references public.pdv_webhook_integrations_v1(id) on delete restrict,
 event_id text not null,
 sale_id text not null,
 revision bigint not null check(revision between 1 and 9007199254740991),
 payload jsonb not null,
 projection_status text not null check(projection_status in ('historical','held','non_fiscal','projected')),
 accepted_at timestamptz not null default now(),
 primary key(integration_id,event_id),
 unique(integration_id,sale_id,revision)
);
alter table public.pdv_webhook_integrations_v1 enable row level security;
alter table public.pdv_webhook_events_v1 enable row level security;
revoke all on public.pdv_webhook_integrations_v1,public.pdv_webhook_events_v1 from public,anon,authenticated;
grant select,insert,update on public.pdv_webhook_integrations_v1,public.pdv_webhook_events_v1 to service_role;

-- Called only by validated server adapter. Lock credential then module, and
-- keep accepted event + receipt update in the same database transaction.
-- Distinct production bearer prefix checked at HTTP boundary.
create function public.pdv_webhook_accept_v1(p_token_hash text,p_event jsonb,p_projection jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare
 g public.pdv_webhook_integrations_v1%rowtype;
 m public.agent_pdv_modules%rowtype;
 old public.agent_pdv_receipts%rowtype;
 old_payload jsonb;
 eid text:=p_event->>'event_id';
 sid text:=p_event->'sale'->>'id';
 tid text:=p_event->>'terminal_id';
 rev bigint;
 latest bigint;
 status text:='held';
 v_receipt jsonb:=p_projection->'receipt';
 receipt_sid text:=v_receipt->>'saleId';
 paid_at timestamptz;
begin
 select * into g from public.pdv_webhook_integrations_v1
 where token_hash=p_token_hash and enabled and expires_at>clock_timestamp() for update;
 if not found then return 'unauthorized'; end if;
 select x.* into m from public.agent_pdv_modules x
 join public.agents a on a.id=x.agent_id and a.organization_id=x.organization_id and a.site_id=x.site_id
 where x.id=g.module_id and x.provider='mini_marketing' and a.status<>'disabled' for update of x;
 if not found then return 'unauthorized'; end if;
 if p_event->>'store_id' is distinct from m.branch_code then return 'store_forbidden'; end if;
 if tid is distinct from g.terminal_id then return 'terminal_forbidden'; end if;
 if not exists(select 1 from public.agent_pdv_terminals b
 join public.cameras c on c.id=b.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
 join public.agent_cameras ac on ac.agent_id=m.agent_id and ac.camera_id=c.id and ac.enabled
 cross join lateral public.pdv_active_local_zone(m.organization_id,c.id,b.zone_id) z
 where b.module_id=m.id and b.terminal_id=tid) then return 'scope_unavailable'; end if;

 if g.rate_window<=clock_timestamp()-interval '60 seconds' then
   update public.pdv_webhook_integrations_v1 set rate_window=clock_timestamp(),rate_count=1 where id=g.id;
 elsif g.rate_count>=60 then return 'rate_limited';
 else update public.pdv_webhook_integrations_v1 set rate_count=rate_count+1 where id=g.id;
 end if;
 if pg_column_size(p_event)>262144 or jsonb_typeof(p_event) is distinct from 'object'
   or p_event->>'schema_version' is distinct from '1.0'
   or coalesce(length(eid),0) not between 1 and 120
   or coalesce(length(sid),0) not between 1 and 120 then return 'conflict'; end if;
 rev:=(p_event->>'revision')::bigint;
 if rev is null or rev not between 1 and 9007199254740991 then return 'conflict'; end if;
 select payload into old_payload from public.pdv_webhook_events_v1 where integration_id=g.id and event_id=eid;
 if found then
   if old_payload=p_event then return 'duplicate'; end if;
   return 'conflict';
 end if;
 if exists(select 1 from public.pdv_webhook_events_v1 where integration_id=g.id and sale_id=sid and revision=rev)
 then return 'conflict'; end if;
 select max(revision) into latest from public.pdv_webhook_events_v1 where integration_id=g.id and sale_id=sid;
 if rev<coalesce(latest,0) then status:='historical';
 elsif p_projection->>'kind'='non_fiscal' then status:='non_fiscal';
 elsif g.projection_enabled and m.enabled and not m.paused and m.activated_at is not null
   and p_projection->>'kind'='receipt' then
   -- Adapter output must still agree with event identity, revision, scope and instants.
   if p_projection->>'sourceSaleId' is distinct from sid
     or p_projection->>'sourceEventId' is distinct from eid
     or (p_projection->>'sourceRevision')::bigint is distinct from rev
     or v_receipt->>'source' is distinct from m.provider
     or v_receipt->>'branchCode' is distinct from m.branch_code
     or v_receipt->>'terminalId' is distinct from tid
     or coalesce(receipt_sid,'') !~ '^[0-9a-f]{64}$'
     or v_receipt->'hasPaymentRecord' is distinct from 'true'::jsonb
     or (v_receipt->>'openedAt')::timestamptz is distinct from (p_event->'sale'->>'started_at')::timestamptz
     or (v_receipt->>'receivedAt')::timestamptz is distinct from (p_event->'sale'->>'completed_at')::timestamptz
   then return 'conflict'; end if;
   paid_at:=(v_receipt->>'receivedAt')::timestamptz;
   if paid_at>=m.activated_at and paid_at>=coalesce(m.sales_visible_from,m.activated_at)
     and paid_at<=clock_timestamp()+interval '5 minutes' then
     select * into old from public.agent_pdv_receipts where module_id=m.id and sale_id=receipt_sid for update;
     if found then
       if old.terminal_id is distinct from tid or old.sale_received_at is distinct from paid_at
         or old.revision>=rev or old.receipt->>'sourceSaleId' is distinct from sid
         or (old.receipt->>'openedAt')::timestamptz is distinct from (v_receipt->>'openedAt')::timestamptz
       then return 'conflict'; end if;
       update public.agent_pdv_receipts set revision=rev,receipt=v_receipt||jsonb_build_object(
         'sourceSaleId',sid,'fiscalDetails',p_projection->'fiscalDetails'),received_at=clock_timestamp()
       where module_id=m.id and sale_id=receipt_sid;
     else
       insert into public.agent_pdv_receipts(module_id,sale_id,terminal_id,revision,receipt,sale_received_at)
       values(m.id,receipt_sid,tid,rev,v_receipt||jsonb_build_object(
         'sourceSaleId',sid,'fiscalDetails',p_projection->'fiscalDetails'),paid_at);
     end if;
     status:='projected';
   end if;
 end if;
 insert into public.pdv_webhook_events_v1(integration_id,event_id,sale_id,revision,payload,projection_status)
 values(g.id,eid,sid,rev,p_event,status);
 if status='historical' then return 'historical'; end if;
 if rev>coalesce(latest,0)+1 then return 'accepted_gap'; end if;
 return 'accepted';
end $$;
revoke all on function public.pdv_webhook_accept_v1(text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_webhook_accept_v1(text,jsonb,jsonb) to service_role;
commit;

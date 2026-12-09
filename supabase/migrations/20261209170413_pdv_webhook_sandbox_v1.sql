-- Isolated sandbox schema. No production sales or camera processing.
-- Do not seed customer IDs, tokens, or enable operational capture.
create table public.pdv_sandbox_integrations_v1 (
 id uuid primary key default gen_random_uuid(),
 token_hash text unique not null check(token_hash ~ '^[a-f0-9]{64}$'),
 store_id text not null,
 terminals text[] not null default '{}',
 enabled boolean not null default false,
 expires_at timestamptz not null,
 rate_window timestamptz not null default now(),
 rate_count integer not null default 0 check(rate_count>=0),
 event_count integer not null default 0 check(event_count between 0 and 2000)
);
create table public.pdv_sandbox_events_v1 (
 integration_id uuid not null references public.pdv_sandbox_integrations_v1(id),
 event_id text not null,
 store_id text not null,terminal_id text not null,sale_id text not null,
 revision bigint not null check(revision>0),payload jsonb not null,
 accepted_at timestamptz not null default now(),
 primary key(integration_id,event_id),
 unique(integration_id,store_id,terminal_id,sale_id,revision)
);
alter table public.pdv_sandbox_integrations_v1 enable row level security;
alter table public.pdv_sandbox_events_v1 enable row level security;
revoke all on public.pdv_sandbox_integrations_v1,public.pdv_sandbox_events_v1 from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_sandbox_integrations_v1,public.pdv_sandbox_events_v1 to service_role;
create function public.pdv_sandbox_accept_v1(p_token_hash text,p_event jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare c public.pdv_sandbox_integrations_v1%rowtype;
 old_payload jsonb; latest bigint; rev bigint;
 store text:=p_event->>'store_id'; terminal text:=p_event->>'terminal_id';
 sale text:=p_event->'sale'->>'id'; eid text:=p_event->>'event_id';
begin
 -- Lock credential row to serialize rate accounting and event/revision writes.
 select * into c from public.pdv_sandbox_integrations_v1
 where token_hash=p_token_hash and enabled and expires_at>clock_timestamp() for update;
 if not found then return 'unauthorized'; end if;
 if store is distinct from c.store_id then return 'store_forbidden'; end if;
 if terminal is null or not coalesce(terminal=any(c.terminals),false) then return 'terminal_forbidden'; end if;
 if c.rate_window<=clock_timestamp()-interval '60 seconds' then
   update public.pdv_sandbox_integrations_v1 set rate_window=clock_timestamp(),rate_count=1 where id=c.id;
 elsif c.rate_count>=60 then return 'rate_limited';
 else update public.pdv_sandbox_integrations_v1 set rate_count=rate_count+1 where id=c.id;
 end if;
 if pg_column_size(p_event)>262144 then return 'conflict'; end if;
 rev:=(p_event->>'revision')::bigint;
 select payload into old_payload from public.pdv_sandbox_events_v1 where integration_id=c.id and event_id=eid;
 if found then
   if old_payload=p_event then return 'duplicate'; end if;
   return 'conflict';
 end if;
 if exists(select 1 from public.pdv_sandbox_events_v1 where integration_id=c.id and store_id=store and terminal_id=terminal and sale_id=sale and revision=rev) then return 'conflict'; end if;
 if c.event_count>=2000 then return 'rate_limited'; end if;
 select max(revision) into latest from public.pdv_sandbox_events_v1
 where integration_id=c.id and store_id=store and terminal_id=terminal and sale_id=sale;
 insert into public.pdv_sandbox_events_v1(integration_id,event_id,store_id,terminal_id,sale_id,revision,payload)
 values(c.id,eid,store,terminal,sale,rev,p_event);
 update public.pdv_sandbox_integrations_v1 set event_count=event_count+1 where id=c.id;
 if rev<coalesce(latest,0) then return 'historical'; end if;
 if rev>coalesce(latest,0)+1 then return 'accepted_gap'; end if;
 return 'accepted';
end;
$$;
revoke all on function public.pdv_sandbox_accept_v1(text,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_sandbox_accept_v1(text,jsonb) to service_role;

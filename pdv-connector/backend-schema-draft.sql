-- EXPERIMENTAL: schema proposal, not an applied Supabase migration.
-- Do not deploy before integration tests and independent security review.
begin;
create table public.agent_pdv_modules (
 id uuid primary key default gen_random_uuid(),
 agent_id uuid not null unique references public.agents(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 site_id uuid not null references public.sites(id) on delete cascade,
 provider text not null check(provider ~ '^[a-z][a-z0-9_-]{0,39}$'),
 branch_code text not null check(length(branch_code) between 1 and 30),
 token_hash text unique check(token_hash ~ '^[0-9a-f]{64}$'),
 enabled boolean not null default false,
 paused boolean not null default true,
 revision bigint not null default 1 check(revision between 1 and 9007199254740991),
 config jsonb,
 updated_at timestamptz not null default now()
);
create table public.agent_pdv_terminals (
 module_id uuid not null references public.agent_pdv_modules(id) on delete cascade,
 terminal_id text not null check(length(terminal_id) between 1 and 60),
 camera_id uuid not null references public.cameras(id) on delete restrict,
 zone_id uuid not null references public.camera_zones(id) on delete restrict,
 primary key(module_id,terminal_id),
 unique(module_id,camera_id,zone_id)
);
create table public.agent_pdv_receipts (
 module_id uuid not null references public.agent_pdv_modules(id) on delete cascade,
 sale_id text not null check(length(sale_id) between 1 and 120),
 terminal_id text not null,
 revision bigint not null check(revision between 1 and 9007199254740991),
 receipt jsonb not null,
 received_at timestamptz not null default now(),
 primary key(module_id,sale_id),
 foreign key(module_id,terminal_id) references public.agent_pdv_terminals(module_id,terminal_id) on delete restrict
);
alter table public.agent_pdv_modules enable row level security;
alter table public.agent_pdv_terminals enable row level security;
alter table public.agent_pdv_receipts enable row level security;
revoke all on public.agent_pdv_modules,public.agent_pdv_terminals,public.agent_pdv_receipts from public,anon,authenticated;
grant select,insert,update,delete on public.agent_pdv_modules,public.agent_pdv_terminals,public.agent_pdv_receipts to service_role;

-- No module may enroll itself. An authorized operator must first provision
-- the installation, provider, store and bindings. Agent proof is checked in API.
create function public.agent_pdv_enroll(p_agent uuid,p_org uuid,p_site uuid,p_hash text)
returns uuid language sql security invoker set search_path='' as $$
 update public.agent_pdv_modules m set token_hash=p_hash,updated_at=now()
 from public.agents a
 where m.agent_id=p_agent and a.id=m.agent_id and a.status<>'disabled'
 and a.organization_id=p_org and a.site_id=p_site
 and m.organization_id=p_org and m.site_id=p_site and m.enabled
 and m.token_hash is null
 returning m.id
$$;

-- Single receipt transaction: locks module for pause/revocation/revision checks.
-- API validates the canonical receipt before invoking this service-only RPC.
create function public.agent_pdv_ingest(p_hash text,p_config_revision bigint,p_revision bigint,p_receipt jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare m public.agent_pdv_modules%rowtype;
 old public.agent_pdv_receipts%rowtype;
 sid text := p_receipt->>'saleId';
 tid text := p_receipt->>'terminalId';
begin
 select x.* into m from public.agent_pdv_modules x
 join public.agents a on a.id=x.agent_id and a.organization_id=x.organization_id and a.site_id=x.site_id
 where x.token_hash=p_hash and x.enabled and not x.paused and a.status<>'disabled' for update of x;
 if not found then return 'unauthorized'; end if;
 if m.revision<>p_config_revision or m.config is null then return 'stale_configuration'; end if;
 if p_receipt->>'source' is distinct from m.provider or p_receipt->>'branchCode' is distinct from m.branch_code then return 'scope_mismatch'; end if;
 if not exists(select 1 from public.agent_pdv_terminals t
 join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
 join public.camera_zones z on z.id=t.zone_id and z.camera_id=c.id and z.organization_id=m.organization_id
 where t.module_id=m.id and t.terminal_id=tid) then return 'scope_mismatch'; end if;
 select * into old from public.agent_pdv_receipts where module_id=m.id and sale_id=sid;
 if found then
   if old.terminal_id<>tid then return 'scope_mismatch'; end if;
   if old.revision=p_revision and old.receipt=p_receipt then return 'accepted'; end if;
   if p_revision<>old.revision+1 then return 'revision_conflict'; end if;
   update public.agent_pdv_receipts set revision=p_revision,receipt=p_receipt,received_at=now()
    where module_id=m.id and sale_id=sid;
 else
   if p_revision<>1 then return 'revision_conflict'; end if;
   insert into public.agent_pdv_receipts(module_id,sale_id,terminal_id,revision,receipt)
     values(m.id,sid,tid,p_revision,p_receipt);
 end if;
 return 'accepted';
end $$;
revoke all on function public.agent_pdv_enroll(uuid,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.agent_pdv_ingest(text,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.agent_pdv_enroll(uuid,uuid,uuid,text) to service_role;
grant execute on function public.agent_pdv_ingest(text,bigint,bigint,jsonb) to service_role;
commit;

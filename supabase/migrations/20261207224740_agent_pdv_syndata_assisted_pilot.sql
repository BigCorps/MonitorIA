-- Isolated Windows PDV pilot. Explicit assisted-setup authorization required.
-- Existing PDV Legal and camera billing tables are not modified.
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
 activated_at timestamptz,
 ready_revision bigint,
 ready_at timestamptz,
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
 sale_received_at timestamptz not null,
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
create function public.agent_pdv_enroll(p_agent uuid,p_org uuid,p_site uuid,p_hash text,p_module uuid)
returns uuid language sql security invoker set search_path='' as $$
 update public.agent_pdv_modules m set token_hash=p_hash,updated_at=now()
 from public.agents a
 where m.agent_id=p_agent and a.id=m.agent_id and a.status<>'disabled'
 and a.organization_id=p_org and a.site_id=p_site
 and m.organization_id=p_org and m.site_id=p_site and m.enabled
 and m.id=p_module and (m.token_hash is null or m.token_hash=p_hash)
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
 if m.activated_at is null or p_receipt->>'receivedAt' is null or
    (p_receipt->>'receivedAt')::timestamptz<m.activated_at then return 'outside_pilot'; end if;
 if p_receipt->>'source' is distinct from m.provider or p_receipt->>'branchCode' is distinct from m.branch_code then return 'scope_mismatch'; end if;
 if not exists(select 1 from public.agent_pdv_terminals t
 join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
 join public.camera_zones z on z.id=t.zone_id and z.organization_id=m.organization_id and z.zone_type='service'
 join public.camera_profiles cp on cp.id=z.camera_profile_id and cp.camera_id=c.id
   and cp.organization_id=m.organization_id and cp.is_active
 where t.module_id=m.id and t.terminal_id=tid) then return 'scope_mismatch'; end if;
 select * into old from public.agent_pdv_receipts where module_id=m.id and sale_id=sid;
 if found then
   if old.terminal_id<>tid then return 'scope_mismatch'; end if;
   if old.revision=p_revision and old.receipt=p_receipt then return 'accepted'; end if;
   if p_revision<>old.revision+1 then return 'revision_conflict'; end if;
   update public.agent_pdv_receipts set revision=p_revision,receipt=p_receipt,sale_received_at=(p_receipt->>'receivedAt')::timestamptz,received_at=now()
    where module_id=m.id and sale_id=sid;
 else
   if p_revision<>1 then return 'revision_conflict'; end if;
   insert into public.agent_pdv_receipts(module_id,sale_id,terminal_id,revision,receipt,sale_received_at)
     values(m.id,sid,tid,p_revision,p_receipt,(p_receipt->>'receivedAt')::timestamptz);
 end if;
 return 'accepted';
end $$;
revoke all on function public.agent_pdv_enroll(uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
revoke all on function public.agent_pdv_ingest(text,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.agent_pdv_enroll(uuid,uuid,uuid,text,uuid) to service_role;
grant execute on function public.agent_pdv_ingest(text,bigint,bigint,jsonb) to service_role;
-- Administrative configuration transaction. Service role only; the future
-- operator endpoint must authenticate an authorized administrator, derive
-- organization/site and audit the actor before calling this function.
create function public.agent_pdv_configure(p_module uuid,p_org uuid,p_site uuid,
 p_expected_revision bigint,p_config jsonb,p_bindings jsonb,p_actor uuid)
returns bigint language plpgsql security invoker set search_path='' as $$
declare m public.agent_pdv_modules%rowtype;
 b jsonb;
 n integer;
 current_bindings jsonb;
 requested_bindings jsonb;
begin
 select * into m from public.agent_pdv_modules
 where id=p_module and organization_id=p_org and site_id=p_site for update;
 if not found or m.revision<>p_expected_revision then raise exception 'module_revision_conflict'; end if;
 if p_actor is null or not m.paused or jsonb_typeof(p_config) is distinct from 'object'
   or jsonb_typeof(p_bindings) is distinct from 'array' then raise exception 'invalid_configuration'; end if;
 if (select count(*) from jsonb_object_keys(p_config))<>7
   or not (p_config ?& array['host','port','database','driver','charset','pollSeconds','adapterRevision'])
   or exists(select 1 from jsonb_each(p_config) k where jsonb_typeof(k.value) not in ('string','number')) then
   raise exception 'invalid_configuration';
 end if;
 n:=jsonb_array_length(p_bindings);
 if n not between 1 and 2 or (select count(distinct x->>'cameraId') from jsonb_array_elements(p_bindings) x)<>1
  or (select count(distinct x->>'terminalId') from jsonb_array_elements(p_bindings) x)<>n
  or (select count(distinct x->>'zoneId') from jsonb_array_elements(p_bindings) x)<>n
 then raise exception 'invalid_bindings'; end if;
 for b in select value from jsonb_array_elements(p_bindings) loop
   if jsonb_typeof(b) is distinct from 'object' or (select count(*) from jsonb_object_keys(b))<>3
     or not (b ?& array['terminalId','cameraId','zoneId'])
     or coalesce(length(b->>'terminalId'),0) not between 1 and 60
     or not exists(select 1 from public.cameras c
       join public.camera_profiles cp on cp.camera_id=c.id and cp.organization_id=p_org and cp.is_active
       join public.camera_zones z on z.camera_profile_id=cp.id and z.organization_id=p_org and z.zone_type='service'
       where c.id=(b->>'cameraId')::uuid and z.id=(b->>'zoneId')::uuid
       and c.organization_id=p_org and c.site_id=p_site)
   then raise exception 'invalid_binding_scope'; end if;
 end loop;
 select coalesce(jsonb_agg(jsonb_build_object('terminalId',terminal_id,'cameraId',camera_id,'zoneId',zone_id)
   order by terminal_id),'[]'::jsonb) into current_bindings from public.agent_pdv_terminals where module_id=m.id;
 select jsonb_agg(x order by x->>'terminalId') into requested_bindings from jsonb_array_elements(p_bindings) x;
 if (m.activated_at is not null or exists(select 1 from public.agent_pdv_receipts where module_id=m.id))
   and (current_bindings<>requested_bindings or m.config is distinct from p_config)
 then raise exception 'configuration_locked_after_receipts'; end if;
 if current_bindings<>requested_bindings then
   delete from public.agent_pdv_terminals where module_id=m.id;
   for b in select value from jsonb_array_elements(requested_bindings) loop
     insert into public.agent_pdv_terminals(module_id,terminal_id,camera_id,zone_id)
     values(m.id,b->>'terminalId',(b->>'cameraId')::uuid,(b->>'zoneId')::uuid);
   end loop;
 end if;
 update public.agent_pdv_modules set config=p_config,paused=true,ready_revision=null,ready_at=null,revision=revision+1,updated_at=now()
 where id=m.id returning revision into m.revision;
 insert into public.agent_pdv_admin_audit(module_id,actor_id,action,revision)
 values(m.id,p_actor,'configure',m.revision);
 return m.revision;
end $$;
revoke all on function public.agent_pdv_configure(uuid,uuid,uuid,bigint,jsonb,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.agent_pdv_configure(uuid,uuid,uuid,bigint,jsonb,jsonb,uuid) to service_role;
-- Read one consistent configuration snapshot; reject stale/inactive zones.
create function public.agent_pdv_control(p_hash text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
   'scope',jsonb_build_object('connectorId',m.id,'organizationId',m.organization_id,'siteId',m.site_id),
   'revision',m.revision,'paused',m.paused or m.config is null,
   'pilot',jsonb_build_object('branchCode',m.branch_code,'activatedAt',m.activated_at),
   'config',case when m.config is null then null else jsonb_build_object(
     'provider',m.provider,'host',m.config->'host','port',m.config->'port',
     'database',m.config->'database','driver',m.config->'driver','charset',m.config->'charset',
     'pollSeconds',m.config->'pollSeconds','adapterRevision',m.config->'adapterRevision',
     'bindings',b.bindings) end,
   'leaseUntil',now()+interval '5 minutes')
 from public.agent_pdv_modules m
 join public.agents a on a.id=m.agent_id and a.organization_id=m.organization_id and a.site_id=m.site_id and a.status<>'disabled'
 cross join lateral (
   select count(*) as n,count(c.id) filter(where cp.id is not null) as valid,
     coalesce(jsonb_agg(jsonb_build_object('terminalId',t.terminal_id,'cameraId',t.camera_id,'zoneId',t.zone_id)
        order by t.terminal_id),'[]'::jsonb) as bindings
   from public.agent_pdv_terminals t
   left join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
   left join public.camera_zones z on z.id=t.zone_id and z.organization_id=m.organization_id and z.zone_type='service'
   left join public.camera_profiles cp on cp.id=z.camera_profile_id and cp.camera_id=c.id
     and cp.organization_id=m.organization_id and cp.is_active
   where t.module_id=m.id
 ) b
 where m.token_hash=p_hash and m.enabled
 and (m.config is null or (b.n between 1 and 2 and b.valid=b.n))
$$;
revoke all on function public.agent_pdv_control(text) from public,anon,authenticated;
grant execute on function public.agent_pdv_control(text) to service_role;
create table public.agent_pdv_admin_audit (
 id uuid primary key default gen_random_uuid(),
 module_id uuid not null references public.agent_pdv_modules(id) on delete restrict,
 actor_id uuid not null,
 action text not null check(action in ('pause','resume','configure','provision')),
 revision bigint not null,
 created_at timestamptz not null default now()
);
alter table public.agent_pdv_admin_audit enable row level security;
revoke all on public.agent_pdv_admin_audit from public,anon,authenticated;
grant select,insert on public.agent_pdv_admin_audit to service_role;
create function public.agent_pdv_set_paused(p_module uuid,p_org uuid,p_site uuid,
 p_expected_revision bigint,p_paused boolean,p_actor uuid)
returns bigint language plpgsql security invoker set search_path='' as $$
declare m public.agent_pdv_modules%rowtype;
begin
 select * into m from public.agent_pdv_modules where id=p_module and organization_id=p_org
   and site_id=p_site for update;
 if not found or m.revision<>p_expected_revision or p_paused is null or p_actor is null then
   raise exception 'invalid_module_action';
 end if;
 if not p_paused and (not m.enabled or m.config is null or m.token_hash is null or
    public.agent_pdv_control(m.token_hash) is null or
    (m.activated_at is null and (m.ready_revision is distinct from m.revision or m.ready_at is null or m.ready_at<now()-interval '15 minutes'))) then
   raise exception 'module_not_ready';
 end if;
 if m.paused=p_paused then return m.revision; end if;
 update public.agent_pdv_modules set paused=p_paused,activated_at=case when not p_paused then coalesce(activated_at,now()) else activated_at end,revision=revision+1,updated_at=now()
 where id=m.id returning revision into m.revision;
 insert into public.agent_pdv_admin_audit(module_id,actor_id,action,revision)
 values(m.id,p_actor,case when p_paused then 'pause' else 'resume' end,m.revision);
 return m.revision;
end $$;
revoke all on function public.agent_pdv_set_paused(uuid,uuid,uuid,bigint,boolean,uuid) from public,anon,authenticated;
grant execute on function public.agent_pdv_set_paused(uuid,uuid,uuid,bigint,boolean,uuid) to service_role;
-- Only a proven Windows installation may be provisioned. Remains paused.
create function public.agent_pdv_provision(p_agent uuid,p_branch text,p_actor uuid)
returns uuid language plpgsql security invoker set search_path='' as $pdv$
declare a public.agents%rowtype; mid uuid;
begin
 if p_actor is null or p_branch is null or p_branch !~ '^[1-9][0-9]{0,9}$' then
   raise exception 'invalid_provision';
 end if;
 select * into a from public.agents where id=p_agent and status<>'disabled'
   and platform='win32' and exists(select 1 from public.agent_installation_keys k where k.agent_id=p_agent and k.installation_platform='desktop');
 if not found or a.organization_id is null or a.site_id is null then raise exception 'installation_not_eligible'; end if;
 -- Only accounts explicitly authorized by an internal operator for this
 -- assisted pilot may create modules. Never infer authorization from pairing.
 if not exists(select 1 from public.billing_accounts b
   join public.sites st on st.organization_id=b.organization_id and st.id=a.site_id
   where b.organization_id=a.organization_id and b.metadata->'syndataAssistedSetup'='true'::jsonb)
 then raise exception 'installation_not_eligible'; end if;
 insert into public.agent_pdv_modules(agent_id,organization_id,site_id,provider,branch_code,enabled,paused)
 values(a.id,a.organization_id,a.site_id,'syndata',p_branch,true,true) returning id into mid;
 insert into public.agent_pdv_admin_audit(module_id,actor_id,action,revision)
 values(mid,p_actor,'provision',1);
 return mid;
end $pdv$;
revoke all on function public.agent_pdv_provision(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.agent_pdv_provision(uuid,text,uuid) to service_role;
-- A preflight acknowledgement is scoped to the exact configuration revision.
-- It is a report from the authenticated module, not independent proof of ERP health.
create function public.agent_pdv_ready(p_hash text,p_revision bigint)
returns boolean language plpgsql security invoker set search_path='' as $ready$
declare m public.agent_pdv_modules%rowtype;
begin
 select * into m from public.agent_pdv_modules where token_hash=p_hash
   and enabled and paused and activated_at is null and revision=p_revision for update;
 if not found or m.config is null or public.agent_pdv_control(p_hash) is null then return false; end if;
 update public.agent_pdv_modules set ready_revision=revision,ready_at=now() where id=m.id;
 return true;
end $ready$;
revoke all on function public.agent_pdv_ready(text,bigint) from public,anon,authenticated;
grant execute on function public.agent_pdv_ready(text,bigint) to service_role;
-- Scoped read model: no access to token, credentials, raw ERP rows or PDV Legal.
create index agent_pdv_receipts_sale_time_idx on public.agent_pdv_receipts(module_id,sale_received_at desc,sale_id);
create function public.agent_pdv_recent_sales(p_org uuid,p_cameras uuid[],p_from timestamptz,p_to timestamptz)
returns jsonb language sql stable security invoker set search_path='' as $recent$
 select coalesce(jsonb_agg(q.payload order by q.sale_received_at desc,q.module_id,q.sale_id),'[]'::jsonb)
 from (
   select r.sale_received_at,r.module_id,r.sale_id,
     jsonb_build_object('scope',jsonb_build_object('id',m.id,'provider',m.provider,'branch_code',m.branch_code),
       'row',jsonb_build_object('module_id',r.module_id,'sale_id',r.sale_id,'terminal_id',r.terminal_id,
         'revision',r.revision,'receipt',r.receipt),
       'binding',jsonb_build_object('module_id',t.module_id,'terminal_id',t.terminal_id,'camera_id',t.camera_id,'zone_id',t.zone_id)) as payload
   from public.agent_pdv_modules m
   join public.agent_pdv_receipts r on r.module_id=m.id
   join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=r.terminal_id
   join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
   where m.organization_id=p_org and m.enabled and m.activated_at is not null
     and cardinality(p_cameras) between 1 and 500 and c.id=any(p_cameras)
     and p_from<p_to and r.sale_received_at>=p_from and r.sale_received_at<p_to
   order by r.sale_received_at desc,r.module_id,r.sale_id limit 51
 ) q
$recent$;
revoke all on function public.agent_pdv_recent_sales(uuid,uuid[],timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.agent_pdv_recent_sales(uuid,uuid[],timestamptz,timestamptz) to service_role;

-- Check every exposed object before committing; no synthetic customer rows.
do $verify$
declare t record; f record; n integer;
begin
 select count(*) into n from pg_class c join pg_namespace ns on ns.oid=c.relnamespace
 where ns.nspname='public' and c.relname in ('agent_pdv_modules','agent_pdv_terminals','agent_pdv_receipts','agent_pdv_admin_audit') and c.relrowsecurity;
 if n<>4 then raise exception 'pdv_rls_missing'; end if;
 for t in select c.oid from pg_class c join pg_namespace ns on ns.oid=c.relnamespace
 where ns.nspname='public' and c.relname in ('agent_pdv_modules','agent_pdv_terminals','agent_pdv_receipts','agent_pdv_admin_audit')
 loop
  if has_table_privilege('anon',t.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',t.oid,'SELECT,INSERT,UPDATE,DELETE') then raise exception 'pdv_table_exposed'; end if;
 end loop;
 select count(*) into n from pg_proc pr join pg_namespace ns on ns.oid=pr.pronamespace
 where ns.nspname='public' and pr.proname in ('agent_pdv_enroll','agent_pdv_ingest','agent_pdv_configure','agent_pdv_control','agent_pdv_set_paused','agent_pdv_provision','agent_pdv_ready','agent_pdv_recent_sales');
 if n<>8 then raise exception 'pdv_rpc_count'; end if;
 for f in select pr.oid,pr.prosecdef from pg_proc pr join pg_namespace ns on ns.oid=pr.pronamespace where ns.nspname='public' and pr.proname like 'agent_pdv_%'
 loop
  if f.prosecdef or has_function_privilege('anon',f.oid,'EXECUTE') or has_function_privilege('authenticated',f.oid,'EXECUTE') or not has_function_privilege('service_role',f.oid,'EXECUTE') then raise exception 'pdv_rpc_exposed'; end if;
 end loop;
 if public.agent_pdv_control(repeat('0',64)) is not null or public.agent_pdv_ready(repeat('0',64),1) or public.agent_pdv_ingest(repeat('0',64),1,1,'{}'::jsonb)<>'unauthorized' then raise exception 'pdv_invalid_token_accepted'; end if;
 begin
  perform public.agent_pdv_provision('00000000-0000-0000-0000-000000000000','1','00000000-0000-0000-0000-000000000001');
  raise exception 'pdv_unknown_agent_accepted';
 exception when others then
  if sqlerrm<>'installation_not_eligible' then raise; end if;
 end;
end $verify$;

commit;

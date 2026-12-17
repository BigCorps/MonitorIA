-- DRAFT: local/sandbox only, not a migration. Do not apply to production.
-- Staging for file imports, NOT a new fiscal engine and NOT the dashboard source.
begin;
create table public.sales_file_modules (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 enabled boolean not null default false,
 paused boolean not null default true,
 approved boolean not null default false,
 -- Separate gate for customer uploads; leave false throughout lab qualification.
 daily_upload_ready boolean not null default false,
 revision bigint not null default 1 check (revision between 1 and 9007199254740991),
 profile jsonb not null check (jsonb_typeof(profile)='object'),
 grants jsonb not null check (jsonb_typeof(grants)='array' and jsonb_array_length(grants) between 1 and 100),
 unique (id, organization_id),
 check (profile->>'organizationId' is not distinct from organization_id::text),
 check (profile->>'moduleId' is not distinct from id::text),
 check (profile->>'revision' is not null and (profile->>'revision')::bigint between 1 and 9007199254740991)
);
create index sales_file_modules_org_idx on public.sales_file_modules(organization_id);

-- Append-only configuration history for fiscal projection, not proof of
-- capture authorization at the event time. No historical profile payload
-- is copied: only revision identities, grants and authorization flags.
create table public.sales_file_module_revisions (
 module_id uuid not null,
 organization_id uuid not null,
 module_revision bigint not null check (module_revision>0),
 profile_revision bigint not null check (profile_revision>0),
 enabled boolean not null,
 paused boolean not null,
 approved boolean not null,
 grants jsonb not null check (jsonb_typeof(grants)='array' and jsonb_array_length(grants) between 1 and 100),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(module_id,organization_id,module_revision,profile_revision),
 unique(module_id,organization_id,module_revision),
 foreign key(module_id,organization_id) references public.sales_file_modules(id,organization_id) on delete cascade
);

create table public.sales_file_receipts (
 module_id uuid not null,
 organization_id uuid not null,
 storage_id text not null check (storage_id ~ '^csv:[0-9a-f]{64}$'),
 branch_code text not null check (length(branch_code) between 1 and 30),
 terminal_id text not null check (length(terminal_id) between 1 and 60),
 source_sale_id text not null check (length(source_sale_id) between 1 and 120),
 state text not null check (state in ('paid','void','refunded','unpaid')),
 source_closed_at timestamptz not null check (isfinite(source_closed_at) and source_closed_at=date_trunc('milliseconds',source_closed_at)),
 profile_revision bigint not null check (profile_revision>0),
 module_revision bigint not null check (module_revision>0),
 binding jsonb not null check (jsonb_typeof(binding)='object'),
 receipt jsonb not null check (jsonb_typeof(receipt)='object'),
 created_at timestamptz not null default now(),
 primary key(module_id,storage_id),
 unique(module_id,branch_code,terminal_id,source_sale_id),
 foreign key(module_id,organization_id) references public.sales_file_modules(id,organization_id) on delete cascade,
 foreign key(module_id,organization_id,module_revision,profile_revision) references public.sales_file_module_revisions(module_id,organization_id,module_revision,profile_revision),
 check (receipt->>'source' is not distinct from 'csv'),
 check (receipt->>'saleId' is not distinct from source_sale_id),
 check (receipt->>'branchCode' is not distinct from branch_code),
 check (receipt->>'terminalId' is not distinct from terminal_id),
 check (receipt->>'hasPaymentRecord' is not distinct from (state in ('paid','refunded'))::text),
 check (receipt->>'isReversed' is not distinct from (state='refunded')::text),
 check ((state in ('paid','refunded')) = (receipt->>'receivedAt' is not null))
);
create index sales_file_receipts_org_time_idx on public.sales_file_receipts(organization_id,source_closed_at desc);
create index sales_file_receipts_module_time_idx on public.sales_file_receipts(module_id,source_closed_at desc,storage_id desc);
alter table public.sales_file_modules enable row level security;
alter table public.sales_file_module_revisions enable row level security;
alter table public.sales_file_receipts enable row level security;
revoke all on public.sales_file_modules,public.sales_file_receipts,public.sales_file_module_revisions from public,anon,authenticated,service_role;
grant select,insert,update on public.sales_file_modules to service_role;
grant select,insert on public.sales_file_receipts to service_role;
grant select on public.sales_file_module_revisions to service_role;

-- Every config edit invalidates outstanding import batches; profile edits must
-- increment profile revision independently, even if enabled remains false.
create function public.sales_file_guard_revision() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if new.id<>old.id or new.organization_id<>old.organization_id then raise exception 'immutable_file_scope'; end if;
 if new is distinct from old and new.revision<=old.revision then raise exception 'stale_file_revision'; end if;
 if new.profile is distinct from old.profile and (new.profile->>'revision')::bigint<=(old.profile->>'revision')::bigint then raise exception 'stale_file_profile'; end if;
 return new;
end; $$;
create trigger sales_file_guard_revision before update on public.sales_file_modules for each row execute function public.sales_file_guard_revision();
-- The migration owner alone writes revision snapshots through this trigger.
-- No caller-supplied parameters, dynamic SQL or callable public RPC. A fixed
-- search_path and qualified table names protect the narrow definer boundary.
create schema sales_file_internal;
revoke all on schema sales_file_internal from public,anon,authenticated,service_role;
create function sales_file_internal.snapshot_revision() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if TG_OP='UPDATE' THEN
  if new.revision=old.revision then return new; end if;
 end if;
 insert into public.sales_file_module_revisions(module_id,organization_id,module_revision,profile_revision,enabled,paused,approved,grants)
 values(new.id,new.organization_id,new.revision,(new.profile->>'revision')::bigint,new.enabled,new.paused,new.approved,new.grants);
 return new;
end; $$;
create trigger sales_file_snapshot_revision after insert or update on public.sales_file_modules for each row execute function sales_file_internal.snapshot_revision();
revoke all on function sales_file_internal.snapshot_revision() from public,anon,authenticated,service_role;


-- Service-only invoker; caller's identity is obtained by the authenticated
-- server, never from multipart/form fields. Database rechecks membership.
create function public.sales_file_load_context(p_actor uuid,p_org uuid,p_module uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare m public.sales_file_modules%rowtype; g jsonb; n integer;
begin
 select * into m from public.sales_file_modules where id=p_module and organization_id=p_org for share;
 if not found or not m.enabled or m.paused or not m.approved then return null; end if;
 perform 1 from public.organization_members where organization_id=p_org and user_id=p_actor and role::text in ('owner','admin') for share;
 if not found then return null; end if;
 for g in select value from jsonb_array_elements(m.grants) loop
  if jsonb_typeof(g)<>'object' or coalesce(length(g->>'branchCode'),0) not between 1 and 30 or coalesce(length(g->>'terminalId'),0) not between 1 and 60 then return null; end if;
  perform 1 from public.cameras c join public.sites s on s.id=c.site_id
  join public.camera_profiles p on p.camera_id=c.id and p.is_active
  join public.camera_zones z on z.camera_profile_id=p.id
  where c.id=(g->>'cameraId')::uuid and s.id=(g->>'siteId')::uuid and z.id=(g->>'zoneId')::uuid
    and c.organization_id=p_org and s.organization_id=p_org and p.organization_id=p_org and z.organization_id=p_org
    and z.zone_type='service' and p.reviewed_at is not null
  for share of c,s,p,z;
  if not found then return null; end if;
  -- Existing fiscal Agent bindings are not reassigned by file imports.
  if exists(select 1 from public.agent_pdv_terminals t join public.agent_pdv_modules a on a.id=t.module_id where t.camera_id=(g->>'cameraId')::uuid and a.enabled) then return null; end if;
 end loop;
 select count(distinct (x->>'branchCode',x->>'terminalId')) into n from jsonb_array_elements(m.grants) x;
 if n<>jsonb_array_length(m.grants) then return null; end if;
 select count(distinct (x->>'cameraId',x->>'zoneId')) into n from jsonb_array_elements(m.grants) x;
 if n<>jsonb_array_length(m.grants) then return null; end if;
 return jsonb_build_object('actorId',p_actor,'organizationId',p_org,'moduleId',p_module,'provider','csv','enabled',m.enabled,'paused',m.paused,'approved',m.approved,'dailyUploadReady',m.daily_upload_ready,'moduleRevision',m.revision,'profile',m.profile,'grants',m.grants);
end; $$;

create function public.sales_file_commit_batch(p_actor uuid,p_org uuid,p_module uuid,p_module_revision bigint,p_profile_revision bigint,p_receipts jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ctx jsonb; x jsonb; r jsonb; g jsonb; prior public.sales_file_receipts%rowtype;
 n integer; duplicates integer:=0; conflicts integer:=0; inserted integer:=0;
begin
 -- Serialize imports/config edits on one module and hold live scope locks until commit.
 perform 1 from public.sales_file_modules where id=p_module and organization_id=p_org for update;
 if not found then raise exception 'file_import_not_authorized'; end if;
 ctx:=public.sales_file_load_context(p_actor,p_org,p_module);
 if ctx is null or (ctx->>'moduleRevision')::bigint is distinct from p_module_revision or (ctx->'profile'->>'revision')::bigint is distinct from p_profile_revision then raise exception 'file_import_stale_scope'; end if;
 if ctx->'profile'->>'sourceFormat'='onii_daily_v1' then raise exception 'invalid_file_batch'; end if;
 if p_receipts is null or jsonb_typeof(p_receipts)<>'array' then raise exception 'invalid_file_batch'; end if;
 n:=jsonb_array_length(p_receipts);
 if n not between 1 and 10000 or pg_column_size(p_receipts)>16000000 then raise exception 'invalid_file_batch'; end if;
 if (select count(distinct e->>'storageId') from jsonb_array_elements(p_receipts) e)<>n
   or (select count(distinct (e->'binding'->>'branchCode',e->'binding'->>'terminalId',e->>'sourceSaleId')) from jsonb_array_elements(p_receipts) e)<>n then raise exception 'invalid_file_batch'; end if;
 -- First pass only validates and compares. Nothing is written until all new
 -- records can be admitted, so a conflict cannot cause partial import.
 for x in select value from jsonb_array_elements(p_receipts) loop
  r:=x->'candidate'->'receipt'; g:=x->'binding';
  if coalesce(jsonb_typeof(r),'null')<>'object' or coalesce(jsonb_typeof(g),'null')<>'object'
     or not (ctx->'grants' @> jsonb_build_array(g))
     or not exists(select 1 from jsonb_array_elements(ctx->'grants') v where v=g)
     or x->>'sourceSaleId' is distinct from r->>'saleId'
     or g->>'branchCode' is distinct from r->>'branchCode' or g->>'terminalId' is distinct from r->>'terminalId'
     or (x->'candidate'->>'profileRevision')::bigint is distinct from p_profile_revision
     or coalesce(x->>'storageId','') !~ '^csv:[0-9a-f]{64}$'
     or coalesce(x->'candidate'->>'state','') not in ('paid','void','refunded','unpaid')
     or x->'candidate'->>'sourceClosedAt' is null
     or r->>'source' is distinct from 'csv'
     or r->>'hasPaymentRecord' is distinct from ((x->'candidate'->>'state') in ('paid','refunded'))::text
     or r->>'isReversed' is distinct from ((x->'candidate'->>'state')='refunded')::text
     or (r->>'receivedAt' is not null) is distinct from ((x->'candidate'->>'state') in ('paid','refunded'))
     or (r->>'receivedAt' is not null and (r->>'receivedAt')::timestamptz is distinct from (x->'candidate'->>'sourceClosedAt')::timestamptz)
     then raise exception 'invalid_file_receipt'; end if;
  -- JSON is written only by the server normalizer; reject arbitrary top-level data.
  if r - array['source','branchCode','terminalId','saleId','openedAt','receivedAt','reversedAt','hasPaymentRecord','isReversed','hasItemCancellation','registeredUnits','cancelledUnits','totalAmount','fiscalDetails'] <> '{}'::jsonb then raise exception 'invalid_file_receipt'; end if;
  select * into prior from public.sales_file_receipts where module_id=p_module and branch_code=r->>'branchCode' and terminal_id=r->>'terminalId' and source_sale_id=r->>'saleId';
  if found then
   if prior.storage_id=x->>'storageId' and prior.receipt=r and prior.binding=g and prior.state=x->'candidate'->>'state' and prior.source_closed_at=(x->'candidate'->>'sourceClosedAt')::timestamptz then duplicates:=duplicates+1; else conflicts:=conflicts+1; end if;
  elsif exists(select 1 from public.sales_file_receipts where module_id=p_module and storage_id=x->>'storageId') then conflicts:=conflicts+1;
  end if;
 end loop;
 if conflicts>0 then return jsonb_build_object('inserted',0,'duplicates',duplicates,'conflicts',conflicts,'blocked',n-duplicates-conflicts); end if;
 for x in select value from jsonb_array_elements(p_receipts) loop
  r:=x->'candidate'->'receipt'; g:=x->'binding';
  if not exists(select 1 from public.sales_file_receipts where module_id=p_module and storage_id=x->>'storageId') then
   insert into public.sales_file_receipts(module_id,organization_id,storage_id,branch_code,terminal_id,source_sale_id,state,source_closed_at,profile_revision,module_revision,binding,receipt)
   values(p_module,p_org,x->>'storageId',r->>'branchCode',r->>'terminalId',r->>'saleId',x->'candidate'->>'state',(x->'candidate'->>'sourceClosedAt')::timestamptz,p_profile_revision,p_module_revision,g,r);
   inserted:=inserted+1;
  end if;
 end loop;
 return jsonb_build_object('inserted',inserted,'duplicates',duplicates,'conflicts',0,'blocked',0);
end; $$;
-- Bounded read for projection qualification only. Scope and grants are
-- rechecked in the same transaction; rows from retired revisions must not
-- disappear silently as if no sales existed.
create function public.sales_file_list_receipts(p_actor uuid,p_org uuid,p_module uuid,p_from timestamptz,p_to timestamptz,
 p_limit integer,p_before_at timestamptz,p_before_id text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ctx jsonb; rows jsonb;
begin
 ctx:=public.sales_file_load_context(p_actor,p_org,p_module);
 if ctx is null then return null; end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
    or p_from>=p_to or p_to-p_from>interval '31 days'
    or p_limit is null or p_limit not between 1 and 200
    or (p_before_at is null)<>(p_before_id is null)
    or (p_before_at is not null and (not isfinite(p_before_at) or p_before_at<p_from or p_before_at>=p_to
       or p_before_id !~ '^csv:[0-9a-f]{64}$')) then raise exception 'invalid_file_projection_range'; end if;
 -- Preserve history across harmless revision changes but require the
 -- current exact grant AND the immutable admitted revision. A removed or
 -- reassigned grant blocks the requested interval instead of reporting zero.
 if exists(select 1 from public.sales_file_receipts r
   left join public.sales_file_module_revisions h
    on (h.module_id,h.organization_id,h.module_revision,h.profile_revision)=(r.module_id,r.organization_id,r.module_revision,r.profile_revision)
   where r.organization_id=p_org and r.module_id=p_module
     and r.source_closed_at>=p_from and r.source_closed_at<p_to
     and (h.module_id is null or not h.enabled or h.paused or not h.approved
       or r.module_revision>(ctx->>'moduleRevision')::bigint or r.profile_revision>(ctx->'profile'->>'revision')::bigint
       or not exists(select 1 from jsonb_array_elements(h.grants) v where v=r.binding)
       or not exists(select 1 from jsonb_array_elements(ctx->'grants') v where v=r.binding)))
   then raise exception 'file_projection_stale_scope'; end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.source_closed_at desc,r.storage_id desc),'[]'::jsonb) into rows
 from (select r.organization_id,r.module_id,r.storage_id,r.branch_code,r.terminal_id,r.source_sale_id,r.state,r.source_closed_at,r.module_revision,r.profile_revision,r.binding,r.receipt,
        jsonb_build_object('organizationId',h.organization_id,'moduleId',h.module_id,'moduleRevision',h.module_revision,'profileRevision',h.profile_revision,
            'enabled',h.enabled,'paused',h.paused,'approved',h.approved,'binding',r.binding) as historical
    from public.sales_file_receipts r
    join public.sales_file_module_revisions h
    on (h.module_id,h.organization_id,h.module_revision,h.profile_revision)=(r.module_id,r.organization_id,r.module_revision,r.profile_revision)
    where r.organization_id=p_org and r.module_id=p_module and r.source_closed_at>=p_from and r.source_closed_at<p_to
      and (p_before_at is null or (r.source_closed_at,r.storage_id)<(p_before_at,p_before_id))
    order by r.source_closed_at desc,r.storage_id desc limit p_limit+1) r;
 return jsonb_build_object('context',ctx,'rows',rows);
end; $$;
revoke all on function public.sales_file_list_receipts(uuid,uuid,uuid,timestamptz,timestamptz,integer,timestamptz,text) from public,anon,authenticated;
grant execute on function public.sales_file_list_receipts(uuid,uuid,uuid,timestamptz,timestamptz,integer,timestamptz,text) to service_role;
revoke all on function public.sales_file_guard_revision() from public,anon,authenticated;
revoke all on function public.sales_file_load_context(uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.sales_file_commit_batch(uuid,uuid,uuid,bigint,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.sales_file_load_context(uuid,uuid,uuid) to service_role;
grant execute on function public.sales_file_commit_batch(uuid,uuid,uuid,bigint,bigint,jsonb) to service_role;
commit;

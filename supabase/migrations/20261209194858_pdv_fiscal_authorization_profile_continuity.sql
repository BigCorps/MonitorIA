-- Preserve stable checkout bindings across physical profile revisions.
-- Keep all original token, tenant, revision, branch and receipt fences.
CREATE OR REPLACE FUNCTION public.agent_pdv_configure(p_module uuid, p_org uuid, p_site uuid, p_expected_revision bigint, p_config jsonb, p_bindings jsonb, p_actor uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
       cross join lateral public.pdv_active_local_zone(p_org,c.id,(b->>'zoneId')::uuid) mapped
       where c.id=(b->>'cameraId')::uuid
       and c.organization_id=p_org and c.site_id=p_site
       and (mapped.zone_id=(b->>'zoneId')::uuid or exists(
         select 1 from public.agent_pdv_terminals existing
         where existing.module_id=m.id and existing.terminal_id=b->>'terminalId'
         and existing.camera_id=c.id and existing.zone_id=(b->>'zoneId')::uuid)))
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
end $function$;

CREATE OR REPLACE FUNCTION public.agent_pdv_control(p_hash text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
   select count(*) as n,count(c.id) filter(where mapped.zone_id is not null) as valid,
     coalesce(jsonb_agg(jsonb_build_object('terminalId',t.terminal_id,'cameraId',t.camera_id,'zoneId',t.zone_id)
        order by t.terminal_id),'[]'::jsonb) as bindings
   from public.agent_pdv_terminals t
   left join public.cameras c on c.id=t.camera_id and c.organization_id=m.organization_id and c.site_id=m.site_id
   left join lateral public.pdv_active_local_zone(m.organization_id,c.id,t.zone_id) mapped on true
   where t.module_id=m.id
 ) b
 where m.token_hash=p_hash and m.enabled
 and (m.config is null or (b.n between 1 and 2 and b.valid=b.n))
$function$;

CREATE OR REPLACE FUNCTION public.agent_pdv_ingest(p_hash text, p_config_revision bigint, p_revision bigint, p_receipt jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
 cross join lateral public.pdv_active_local_zone(m.organization_id,c.id,t.zone_id) mapped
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
end $function$;

CREATE OR REPLACE FUNCTION public.pdv_guard_profile_continuity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 -- Old application builds cannot activate a different bound profile during
 -- deployment. Only the version-aware activation RPC may do so.
 if current_setting('monitoria.pdv_versioned_activation',true) is distinct from 'on' and exists(
  select 1 from public.agent_pdv_terminals t join public.agent_pdv_modules m on m.id=t.module_id
  join public.camera_zones z on z.id=t.zone_id and z.organization_id=m.organization_id
  join public.camera_profiles p on p.id=z.camera_profile_id and p.camera_id=t.camera_id and p.organization_id=m.organization_id
  where m.organization_id=new.organization_id and t.camera_id=new.camera_id and not p.is_active
 ) then raise exception 'pdv_profile_versioned_activation_required';end if;
 if exists(select 1 from public.agent_pdv_terminals t
  join public.agent_pdv_modules m on m.id=t.module_id
  where m.organization_id=new.organization_id and t.camera_id=new.camera_id
  and not exists(select 1 from public.pdv_active_local_zone(m.organization_id,t.camera_id,t.zone_id)))
 then raise exception 'pdv_profile_zone_mapping_required';end if;
 if exists(select 1 from public.agent_pdv_terminals t
  join public.agent_pdv_modules m on m.id=t.module_id
  cross join lateral public.pdv_active_local_zone(m.organization_id,t.camera_id,t.zone_id) x
  where m.organization_id=new.organization_id and t.camera_id=new.camera_id
  group by x.zone_id having count(*)>1)
 then raise exception 'pdv_profile_zone_mapping_ambiguous';end if;
 if exists(select 1 from public.pdv_legal_camera_bindings b
  join public.camera_zones z on z.id=b.zone_id and z.organization_id=b.organization_id
  join public.camera_profiles p on p.id=z.camera_profile_id
  where b.organization_id=new.organization_id and b.camera_id=new.camera_id
    and b.status='draft' and not p.is_active)
 then raise exception 'pdv_legacy_profile_mapping_required';end if;
 -- Check the actual fiscal control authorization, not merely visual mapping.
 if exists(select 1 from public.agent_pdv_modules m
  join public.agents a on a.id=m.agent_id and a.organization_id=m.organization_id and a.site_id=m.site_id and a.status<>'disabled'
  where m.organization_id=new.organization_id and m.enabled and m.config is not null
  and m.token_hash is not null
  and exists(select 1 from public.agent_pdv_terminals t where t.module_id=m.id and t.camera_id=new.camera_id)
  and public.agent_pdv_control(m.token_hash) is null)
 then raise exception 'pdv_profile_fiscal_control_unavailable';end if;
 return new;
end $function$;

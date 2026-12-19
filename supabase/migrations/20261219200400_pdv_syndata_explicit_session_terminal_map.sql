-- Optional per-module shift inventory, never inferred from global store code.
-- Preserve the legacy control envelope exactly when no explicit map exists.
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
 if (select count(*) from jsonb_object_keys(p_config))<>(case when p_config ? 'sessionTerminalMap' then 8 else 7 end)
   or not (p_config ?& array['host','port','database','driver','charset','pollSeconds','adapterRevision'])
   or exists(select 1 from jsonb_each(p_config) k where k.key<>'sessionTerminalMap' and jsonb_typeof(k.value) not in ('string','number')) then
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
 if p_config ? 'sessionTerminalMap' then
   if jsonb_typeof(p_config->'sessionTerminalMap') is distinct from 'object' then
     raise exception 'invalid_session_terminal_map';
   end if;
   if (select count(*) from jsonb_object_keys(p_config->'sessionTerminalMap')) not between 1 and 16
    or exists(select 1 from jsonb_each(p_config->'sessionTerminalMap') s
      where s.key !~ '^[1-9][0-9]{0,9}$' or jsonb_typeof(s.value) is distinct from 'string'
        or not exists(select 1 from jsonb_array_elements(p_bindings) x where x->>'terminalId'=(s.value#>>'{}')))
    or exists(select 1 from jsonb_array_elements(p_bindings) x
      where not exists(select 1 from jsonb_each_text(p_config->'sessionTerminalMap') s where s.value=x->>'terminalId'))
   then raise exception 'invalid_session_terminal_map'; end if;
   if exists(select 1 from jsonb_object_keys(p_config->'sessionTerminalMap') s(key) where s.key::bigint>2147483647)
   then raise exception 'invalid_session_terminal_map'; end if;
 end if;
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
     'bindings',b.bindings) || case when m.config ? 'sessionTerminalMap' then
     jsonb_build_object('sessionTerminalMap',m.config->'sessionTerminalMap') else '{}'::jsonb end end,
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

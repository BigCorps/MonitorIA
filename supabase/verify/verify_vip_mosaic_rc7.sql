-- Run after all RC.7 schema additions. These checks use metadata only.
do $$
begin
  if to_regprocedure('public.read_vip_mosaic_managed_policy(uuid)') is null
    or to_regprocedure('public.evaluate_vip_mosaic_health()') is null
    or to_regprocedure('public.request_vip_mosaic_operation(uuid,uuid)') is null then
    raise exception 'rc7_missing_rpc';
  end if;
  if has_function_privilege('anon','public.read_vip_mosaic_managed_policy(uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.request_vip_mosaic_operation(uuid,uuid)','EXECUTE')
    or has_table_privilege('authenticated','public.vip_mosaic_setup_transport','SELECT')
    or has_table_privilege('authenticated','public.vip_mosaic_managed_policies','UPDATE')
    or not has_function_privilege('service_role','public.read_vip_mosaic_managed_policy(uuid)','EXECUTE') then
    raise exception 'rc7_unexpected_access';
  end if;
  if exists (select from pg_class where oid in ('public.vip_mosaic_setup_transport'::regclass,
    'public.vip_mosaic_setup_map_revisions'::regclass,'public.vip_mosaic_managed_policies'::regclass,
    'public.vip_mosaic_operation_requests'::regclass,'public.vip_mosaic_health_cycle'::regclass) and not relrowsecurity) then
    raise exception 'rc7_rls_missing';
  end if;
end
$$;

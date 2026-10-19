-- Restore VIP live-ingestion authorization without replacing recording/trial logic.
-- Fail closed on unexpected production drift; preserve function ACLs.
do $migration$
declare
  definition text := pg_get_functiondef('private.enforce_monitoria_analysis_entitlement()'::regprocedure);
  anchor text := '  -- Caminho original de câmeras ao vivo, preservado.';
  addition text := $patch$
  -- VIP authorization must agree with the camera resolver. Do not manufacture
  -- a Standard subscription or accept footage captured before the VIP period.
  if exists (
    select 1
    from (
    select contract.* from public.vip_project_cameras link
    join public.vip_projects project
      on project.id=link.project_id and project.organization_id=link.organization_id
    join public.vip_contracts contract
      on contract.project_id=project.id and contract.organization_id=project.organization_id
    where link.camera_id=new.camera_id and link.organization_id=new.organization_id
      and link.status='active' and project.status='active'
      and contract.status in ('active','grace_period')
    order by contract.activated_at desc nulls last,contract.created_at desc
    limit 1
    ) contract
    where private.vip_contract_is_current(contract::public.vip_contracts)
      and new.started_at >= contract.base_period_start
      and new.started_at < case when contract.status='grace_period'
        then coalesce(nullif(contract.metadata->>'graceEndsAt','')::timestamptz,contract.base_period_end)
        else contract.base_period_end end
  ) then
    new.analysis_plan_code := 'intensive';
    new.trial_run_id := null;
    return new;
  end if;

$patch$;
begin
  if strpos(definition, 'VIP authorization must agree') > 0 then
    raise exception 'vip_live_analysis_patch_already_present';
  end if;
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'vip_live_analysis_patch_anchor_mismatch';
  end if;
  execute replace(definition,anchor,addition||anchor);
end;
$migration$;

-- Staff-approved single-checkout onboarding and atomic branch activation.
alter table public.pdv_legal_official_branches
  add column target_camera_id uuid references public.cameras(id) on delete restrict,
  add column target_zone_id uuid references public.camera_zones(id) on delete restrict,
  add column approved_by uuid references auth.users(id) on delete set null;
alter table public.pdv_legal_official_branches
  drop constraint pdv_legal_official_branches_terminal_ids_check,
  add constraint pdv_legal_official_branches_terminal_ids_check check (
    (cardinality(terminal_ids)=0 and status='approved' and target_camera_id is not null and target_zone_id is not null)
    or (cardinality(terminal_ids) between 1 and 20 and array_position(terminal_ids,null) is null
      and array_to_string(terminal_ids,',') ~ '^[A-F0-9]{12}(,[A-F0-9]{12})*$')
  ),
  add constraint pdv_legal_official_branches_target_pair_check check ((target_camera_id is null)=(target_zone_id is null));

CREATE FUNCTION public.activate_pdv_official_branch(p_org uuid, p_branch text, p_expected_updated_at timestamp with time zone, p_actor uuid, p_terminal_ids text[], p_ciphertext text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare cfg public.pdv_legal_official_branches%rowtype; n int;
begin
 if p_actor is null or not exists(select 1 from public.organization_members m where m.organization_id=p_org and m.user_id=p_actor and m.role in ('owner','admin'))
   or length(p_ciphertext) not between 20 and 5000 or cardinality(p_terminal_ids) not between 1 and 20
   or array_position(p_terminal_ids,null) is not null or array_to_string(p_terminal_ids,',') !~ '^[A-F0-9]{12}(,[A-F0-9]{12})*$'
   or cardinality(p_terminal_ids)<>(select count(distinct x) from unnest(p_terminal_ids) x)
 then return false; end if;
 select * into cfg from public.pdv_legal_official_branches where organization_id=p_org and branch_code=p_branch for update;
 if not found or cfg.updated_at is distinct from p_expected_updated_at or not exists(select 1 from public.pdv_legal_read_budgets where organization_id=p_org and enabled) then return false; end if;
 if cardinality(cfg.terminal_ids)=0 then
   if cfg.status<>'approved' or cardinality(p_terminal_ids)<>1
      or not exists(select 1 from public.cameras c join public.camera_profiles p on p.camera_id=c.id and p.organization_id=p_org and p.is_active
          join public.camera_zones z on z.camera_profile_id=p.id and z.organization_id=p_org and z.zone_type='service'
          join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=p_org
          where c.organization_id=p_org and c.site_id=cfg.site_id and c.id=cfg.target_camera_id and c.pairing_status='paired'
          and z.id=cfg.target_zone_id and e.monitoring_allowed and (e.capture_ends_at is null or e.capture_ends_at>now()))
      or exists(select 1 from public.pdv_legal_camera_bindings b where b.organization_id=p_org and (b.branch_code=p_branch or b.camera_id=cfg.target_camera_id))
   then return false; end if;
   -- The legacy compatibility row stores a real verified credential on first enrollment only.
   insert into public.pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference,status,configured_by)
   values(p_org,p_ciphertext,cfg.authorization_reference,'paused',p_actor) on conflict(organization_id) do nothing;
   insert into public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id,status,configured_by)
   values(p_org,cfg.target_camera_id,p_branch,p_terminal_ids[1],cfg.target_zone_id,'draft',p_actor);
 else
   if not (cfg.terminal_ids @> p_terminal_ids and cfg.terminal_ids <@ p_terminal_ids) then return false; end if;
 end if;
 select count(*) into n from public.pdv_legal_camera_bindings b
 join public.cameras c on c.id=b.camera_id and c.organization_id=b.organization_id and c.site_id=cfg.site_id and c.pairing_status='paired'
 join public.camera_zones z on z.id=b.zone_id and z.organization_id=b.organization_id and z.zone_type='service'
 join public.camera_profiles p on p.id=z.camera_profile_id and p.camera_id=c.id and p.organization_id=b.organization_id and p.is_active
 join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=b.organization_id
 where b.organization_id=p_org and b.branch_code=p_branch and b.status='draft' and b.terminal_id=any(p_terminal_ids)
 and e.monitoring_allowed and (e.capture_ends_at is null or e.capture_ends_at>now());
 if n<>cardinality(p_terminal_ids) or (select count(*) from public.pdv_legal_camera_bindings b where b.organization_id=p_org and b.branch_code=p_branch)<>n
 then raise exception 'pdv_branch_binding_changed'; end if;
 update public.pdv_legal_official_branches set terminal_ids=p_terminal_ids,credential_ciphertext=p_ciphertext,status='enabled',
   configured_by=p_actor,validated_at=clock_timestamp(),updated_at=clock_timestamp(),last_attempt_at=null
 where organization_id=p_org and branch_code=p_branch;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values(p_org,p_actor,'pdv_official_branch_validated','organization',p_org,
 jsonb_build_object('branchCode',p_branch,'siteId',cfg.site_id,'terminalIds',p_terminal_ids));
 return true;
end $function$;

CREATE FUNCTION public.approve_pdv_official_single_checkout(p_org uuid, p_branch text, p_site uuid, p_camera uuid, p_zone uuid, p_reference text, p_actor uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if p_branch !~ '^[1-9][0-9]{0,9}$' or length(p_reference) not between 8 and 250 or p_actor is null
    or not exists(select 1 from public.cameras c join public.sites s on s.id=c.site_id and s.organization_id=c.organization_id
      join public.camera_profiles p on p.camera_id=c.id and p.organization_id=c.organization_id and p.is_active
      join public.camera_zones z on z.camera_profile_id=p.id and z.organization_id=c.organization_id
      where c.organization_id=p_org and c.site_id=p_site and c.id=p_camera and c.pairing_status='paired'
        and z.id=p_zone and z.zone_type='service')
    or exists(select 1 from public.pdv_legal_camera_bindings b where b.organization_id=p_org and (b.branch_code=p_branch or b.camera_id=p_camera))
    or exists(select 1 from public.pdv_legal_official_branches b where b.organization_id=p_org and (b.branch_code=p_branch or b.target_camera_id=p_camera))
    or exists(select 1 from public.pdv_legal_sync_checkpoints b where b.organization_id=p_org and b.branch_code=p_branch)
 then return false; end if;
 insert into public.pdv_legal_read_budgets(organization_id,enabled,min_interval_ms)
 values(p_org,true,1000) on conflict(organization_id) do nothing;
 if not exists(select 1 from public.pdv_legal_read_budgets where organization_id=p_org and enabled) then return false; end if;
 insert into public.pdv_legal_official_branches(organization_id,branch_code,site_id,authorization_reference,terminal_ids,status,target_camera_id,target_zone_id,approved_by)
 values(p_org,p_branch,p_site,p_reference,array[]::text[],'approved',p_camera,p_zone,p_actor);
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata)
 values(p_org,p_actor,'pdv_official_branch_approved','organization',p_org,
  jsonb_build_object('branchCode',p_branch,'siteId',p_site,'cameraId',p_camera,'zoneId',p_zone,'authorizationReference',p_reference));
 return true;
end $function$;

CREATE FUNCTION public.pdv_legal_try_reserve_official_validation_slot(p_org uuid, p_branch text, p_expected_updated_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare b record; instant timestamptz;
begin
 if not exists(select 1 from public.pdv_legal_official_branches c where c.organization_id=p_org and c.branch_code=p_branch
   and c.updated_at=p_expected_updated_at and c.status in ('approved','enabled','paused')) then return false; end if;
 select enabled,min_interval_ms,next_allowed_at into b from public.pdv_legal_read_budgets where organization_id=p_org for update;
 if not found or not b.enabled then return false; end if;
 instant:=clock_timestamp();
 if instant<b.next_allowed_at then return false; end if;
 update public.pdv_legal_read_budgets set next_allowed_at=instant+b.min_interval_ms*interval '1 millisecond',updated_at=instant where organization_id=p_org;
 return true;
end $function$;

revoke all on function public.approve_pdv_official_single_checkout(uuid,text,uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
revoke all on function public.pdv_legal_try_reserve_official_validation_slot(uuid,text,timestamptz) from public,anon,authenticated;
revoke all on function public.activate_pdv_official_branch(uuid,text,timestamptz,uuid,text[],text) from public,anon,authenticated;
grant execute on function public.approve_pdv_official_single_checkout(uuid,text,uuid,uuid,uuid,text,uuid) to service_role;
grant execute on function public.pdv_legal_try_reserve_official_validation_slot(uuid,text,timestamptz) to service_role;
grant execute on function public.activate_pdv_official_branch(uuid,text,timestamptz,uuid,text[],text) to service_role;

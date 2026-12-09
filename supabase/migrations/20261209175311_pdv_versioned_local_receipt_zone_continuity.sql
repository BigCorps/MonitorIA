set local lock_timeout='3s';
set local statement_timeout='30s';
-- Versioned local checkout evidence, validated against isolated PostgreSQL fixtures.
-- Stable terminal zone identifiers remain untouched. Each local receipt clip
-- freezes the actual profile zone used for its analysis.
alter table public.pdv_sale_clips add column analysis_zone_id uuid;
update public.pdv_sale_clips set analysis_zone_id=zone_id where local_module_id is not null;
alter table public.pdv_sale_clips
 add constraint pdv_sale_clips_analysis_zone_fk foreign key(analysis_zone_id) references public.camera_zones(id) on delete restrict,
 add constraint pdv_sale_clips_local_analysis_zone_check check(local_module_id is null or analysis_zone_id is not null);

-- Resolve only an unambiguous named service zone in the active profile of
-- the SAME organization and camera. The old zone ID is the stable slot.
create function public.pdv_active_local_zone(p_org uuid,p_camera uuid,p_anchor uuid)
returns table(zone_id uuid,profile_id uuid,polygon jsonb)
language sql stable security invoker set search_path=''
as $$
 with candidates as (
  select nz.id as zone_id,np.id as profile_id,nz.polygon
  from public.camera_zones oz
  join public.camera_profiles op on op.id=oz.camera_profile_id
   and op.organization_id=p_org and op.camera_id=p_camera
  join public.camera_profiles np on np.organization_id=p_org
   and np.camera_id=p_camera and np.is_active
  join public.camera_zones nz on nz.camera_profile_id=np.id
   and nz.organization_id=p_org and nz.zone_type='service'
   and ((op.is_active and nz.id=oz.id) or (not op.is_active and nz.name=oz.name))
  where oz.id=p_anchor and oz.organization_id=p_org and oz.zone_type='service'
 )
 select c.zone_id,c.profile_id,c.polygon from candidates c
 where (select count(*) from candidates)=1
$$;
revoke all on function public.pdv_active_local_zone(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_active_local_zone(uuid,uuid,uuid) to service_role;

create function public.pdv_freeze_local_clip_zone() returns trigger
language plpgsql security invoker set search_path='' as $$
declare resolved uuid; frozen uuid; version_count integer;
begin
 if tg_op='UPDATE' then
  if old.local_module_id is not null or new.local_module_id is not null then
   if (new.analysis_zone_id,new.zone_id,new.local_module_id,new.organization_id,new.camera_id,new.branch_code,new.terminal_id,new.sale_id,new.agent_id)
     is distinct from
      (old.analysis_zone_id,old.zone_id,old.local_module_id,old.organization_id,old.camera_id,old.branch_code,old.terminal_id,old.sale_id,old.agent_id)
   then raise exception 'pdv_clip_zone_immutable';end if;
  end if;
  return new;
 end if;
 if new.local_module_id is null then
  if new.analysis_zone_id is not null then raise exception 'pdv_legacy_zone_snapshot_not_enabled';end if;
  return new;
 end if;
 perform pg_advisory_xact_lock(hashtextextended(new.camera_id::text,0));
 if not exists(select 1 from public.agent_pdv_terminals t
  join public.agent_pdv_modules m on m.id=t.module_id
  where t.module_id=new.local_module_id and t.camera_id=new.camera_id
    and t.terminal_id=new.terminal_id and t.zone_id=new.zone_id
    and m.organization_id=new.organization_id and m.agent_id=new.agent_id and m.branch_code=new.branch_code
    and m.enabled and not m.paused) then raise exception 'pdv_clip_binding_invalid';end if;
 select x.zone_id into resolved from public.pdv_active_local_zone(new.organization_id,new.camera_id,new.zone_id) x;
 if resolved is null then raise exception 'pdv_profile_zone_mapping_required';end if;
 -- All parts of an already issued receipt preserve its first zone version.
 select count(distinct cl.analysis_zone_id),min(cl.analysis_zone_id::text)::uuid into version_count,frozen
 from public.pdv_sale_clips cl where cl.organization_id=new.organization_id
 and cl.local_module_id=new.local_module_id and cl.camera_id=new.camera_id
 and cl.agent_id=new.agent_id and cl.terminal_id=new.terminal_id
 and cl.branch_code=new.branch_code and cl.sale_id=new.sale_id and cl.zone_id=new.zone_id;
 if version_count>1 then raise exception 'pdv_clip_zone_version_conflict';end if;
 -- Caller cannot choose a different physical zone.
 new.analysis_zone_id:=coalesce(frozen,resolved);
 return new;
end $$;
revoke all on function public.pdv_freeze_local_clip_zone() from public,anon,authenticated;
create trigger pdv_freeze_local_clip_zone_insert before insert on public.pdv_sale_clips
 for each row execute function public.pdv_freeze_local_clip_zone();
create trigger pdv_freeze_local_clip_zone_update before update of analysis_zone_id,zone_id,local_module_id,organization_id,camera_id,branch_code,terminal_id,sale_id,agent_id on public.pdv_sale_clips
 for each row execute function public.pdv_freeze_local_clip_zone();

-- Guard the final transactional state (not the temporary all-inactive state
-- inside activate_camera_profile). Legacy PDV Legal has different shared-zone
-- and calibration contracts: fail safely until that path is migrated too.
create function public.pdv_guard_profile_continuity() returns trigger
language plpgsql security invoker set search_path='' as $$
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
 return new;
end $$;
revoke all on function public.pdv_guard_profile_continuity() from public,anon,authenticated;
create constraint trigger pdv_guard_profile_continuity
 after update on public.camera_profiles deferrable initially deferred
 for each row when(old.is_active is distinct from new.is_active)
 execute function public.pdv_guard_profile_continuity();

-- Version-aware server action validates the proposed polygon before invoking
-- this service-role-only wrapper. The existing activation remains atomic and
-- retains all existing profile/operational-access logic.
create function public.activate_camera_profile_with_pdv_versions(p_organization_id uuid,p_profile_id uuid,p_reviewed_by uuid)
returns table(camera_id uuid,active_profile_id uuid,active_version integer)
language plpgsql security invoker set search_path='' as $$
begin
 perform set_config('monitoria.pdv_versioned_activation','on',true);
 return query select a.camera_id,a.active_profile_id,a.active_version
 from public.activate_camera_profile(p_organization_id,p_profile_id,p_reviewed_by) a;
end $$;
revoke all on function public.activate_camera_profile_with_pdv_versions(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.activate_camera_profile_with_pdv_versions(uuid,uuid,uuid) to service_role;

-- Profile versions are immutable when used as a checkout anchor or frozen
-- evidence. The supported editor creates a new version instead.
create function public.pdv_guard_frozen_zone_edit() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if (new.polygon,new.name,new.zone_type,new.camera_profile_id,new.organization_id)
   is distinct from (old.polygon,old.name,old.zone_type,old.camera_profile_id,old.organization_id)
 and (
  exists(select 1 from public.agent_pdv_terminals t where t.zone_id=old.id)
  or exists(select 1 from public.pdv_sale_clips c where c.local_module_id is not null and c.analysis_zone_id=old.id)
  or exists(select 1 from public.pdv_legal_camera_bindings b where b.zone_id=old.id)
 ) then raise exception 'pdv_frozen_zone_immutable';end if;
 return new;
end $$;
revoke all on function public.pdv_guard_frozen_zone_edit() from public,anon,authenticated;
create trigger pdv_guard_frozen_zone_edit before update on public.camera_zones
 for each row execute function public.pdv_guard_frozen_zone_edit();

create index pdv_sale_clips_analysis_zone_idx on public.pdv_sale_clips(analysis_zone_id) where analysis_zone_id is not null;

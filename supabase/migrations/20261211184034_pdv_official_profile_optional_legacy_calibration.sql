CREATE OR REPLACE FUNCTION public.activate_pdv_official_same_checkout_profile(p_org uuid, p_camera uuid, p_profile uuid, p_binding uuid, p_expected_old_zone uuid)
 RETURNS TABLE(camera_id uuid, active_profile_id uuid, active_version integer)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare b public.pdv_legal_camera_bindings%rowtype; oldz public.camera_zones%rowtype; newz public.camera_zones%rowtype; oldp public.camera_profiles%rowtype; newp public.camera_profiles%rowtype; ob public.pdv_legal_official_branches%rowtype; n integer;
begin
 if current_user<>'service_role' then raise exception 'service_role_required';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_camera::text,0));
 select * into b from public.pdv_legal_camera_bindings x where x.id=p_binding and x.organization_id=p_org and x.camera_id=p_camera and x.zone_id=p_expected_old_zone and x.status='draft' for update;
 if not found then raise exception 'binding_changed';end if;
 if (select count(*) from public.pdv_legal_camera_bindings x where x.organization_id=p_org and x.camera_id=p_camera and x.status='draft')<>1 or exists(select 1 from public.agent_pdv_terminals t join public.agent_pdv_modules m on m.id=t.module_id where m.organization_id=p_org and t.camera_id=p_camera) then raise exception 'single_official_checkout_required';end if;
 select * into ob from public.pdv_legal_official_branches x where x.organization_id=p_org and x.branch_code=b.branch_code and x.status='enabled' and x.capture_enabled and b.terminal_id=any(x.terminal_ids) for update;
 if not found or cardinality(ob.terminal_ids)<>1 or not exists(select 1 from public.cameras c where c.id=p_camera and c.organization_id=p_org and c.site_id=ob.site_id and c.pairing_status='paired') or (ob.target_camera_id is not null and ob.target_camera_id<>p_camera) or (ob.target_zone_id is not null and ob.target_zone_id<>b.zone_id) then raise exception 'official_scope_changed';end if;
 select * into oldz from public.camera_zones z where z.id=b.zone_id and z.organization_id=p_org and z.zone_type='service';
 select * into oldp from public.camera_profiles p where p.id=oldz.camera_profile_id and p.organization_id=p_org and p.camera_id=p_camera and p.is_active;
 select * into newp from public.camera_profiles p where p.id=p_profile and p.organization_id=p_org and p.camera_id=p_camera and not p.is_active for update;
 if oldp.id is null or newp.id is null or newp.version<=oldp.version or exists(select 1 from public.camera_profiles p where p.organization_id=p_org and p.camera_id=p_camera and p.version>newp.version) then raise exception 'profile_changed';end if;
 select count(*) into n from public.camera_zones z where z.camera_profile_id=p_profile and z.organization_id=p_org and z.zone_type='service' and z.name=oldz.name and z.polygon=oldz.polygon;
 if n<>1 then raise exception 'checkout_geometry_changed_or_ambiguous';end if;
 select * into newz from public.camera_zones z where z.camera_profile_id=p_profile and z.organization_id=p_org and z.zone_type='service' and z.name=oldz.name and z.polygon=oldz.polygon;
 if exists(select 1 from public.pdv_sale_clips c where c.organization_id=p_org and c.camera_id=p_camera and c.branch_code=b.branch_code and c.terminal_id=b.terminal_id and c.status in ('pending','claimed','retry')) then raise exception 'capture_in_progress';end if;
 if to_regclass('public.pdv_visual_calibrations') is not null then
  execute 'select count(*) from public.pdv_visual_calibrations c where c.organization_id=$1 and c.camera_id=$2 and c.approved and c.revoked_at is null' into n using p_org,p_camera;
  if n>0 then raise exception 'legacy_calibration_requires_review';end if;
 end if;
 insert into public.pdv_legal_official_zone_history(binding_id,organization_id,camera_id,branch_code,terminal_id,zone_id) values(b.id,p_org,p_camera,b.branch_code,b.terminal_id,b.zone_id) on conflict do nothing;
 update public.pdv_legal_camera_bindings set zone_id=newz.id,updated_at=now() where id=b.id;
 if ob.target_zone_id is not null then update public.pdv_legal_official_branches set target_zone_id=newz.id,updated_at=now() where organization_id=p_org and branch_code=b.branch_code;end if;
 return query select a.camera_id,a.active_profile_id,a.active_version from public.activate_camera_profile(p_org,p_profile,null) a;
end $function$
;
-- The trigger checks only immutable history for the row being edited; no data is exposed.
alter function public.pdv_guard_official_historical_zone() security definer;

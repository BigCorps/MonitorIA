create table public.pdv_legal_official_zone_history (
 binding_id uuid not null references public.pdv_legal_camera_bindings(id) on delete cascade,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 camera_id uuid not null references public.cameras(id) on delete cascade,
 branch_code text not null, terminal_id text not null,
 zone_id uuid not null references public.camera_zones(id) on delete restrict,
 retired_at timestamptz not null default now(),
 primary key(binding_id,zone_id)
);
alter table public.pdv_legal_official_zone_history enable row level security;
revoke all on public.pdv_legal_official_zone_history from public,anon,authenticated,service_role;
grant select,insert on public.pdv_legal_official_zone_history to service_role;
create function public.pdv_official_checkout_zone_versions(p_org uuid,p_camera uuid,p_branch text,p_terminal text,p_current_zone uuid)
returns table(zone_id uuid) language sql stable security invoker set search_path='' as $$
 select h.zone_id from public.pdv_legal_official_zone_history h
 join public.pdv_legal_camera_bindings b on b.id=h.binding_id and b.organization_id=h.organization_id and b.camera_id=h.camera_id and b.branch_code=h.branch_code and b.terminal_id=h.terminal_id
 join public.pdv_legal_official_branches ob on ob.organization_id=b.organization_id and ob.branch_code=b.branch_code and ob.status='enabled' and ob.capture_enabled and b.terminal_id=any(ob.terminal_ids)
 join public.cameras c on c.id=b.camera_id and c.organization_id=b.organization_id and c.site_id=ob.site_id
 where b.organization_id=p_org and b.camera_id=p_camera and b.branch_code=p_branch and b.terminal_id=p_terminal and b.zone_id=p_current_zone and b.status='draft'
$$;
revoke all on function public.pdv_official_checkout_zone_versions(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.pdv_official_checkout_zone_versions(uuid,uuid,text,text,uuid) to service_role;
create function public.pdv_guard_official_historical_zone() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.polygon,new.name,new.zone_type,new.camera_profile_id,new.organization_id) is distinct from (old.polygon,old.name,old.zone_type,old.camera_profile_id,old.organization_id) and exists(select 1 from public.pdv_legal_official_zone_history h where h.zone_id=old.id) then raise exception 'pdv_frozen_zone_immutable'; end if;
 return new;
end $$;
revoke all on function public.pdv_guard_official_historical_zone() from public,anon,authenticated;
create trigger pdv_guard_official_historical_zone before update on public.camera_zones for each row execute function public.pdv_guard_official_historical_zone();

-- Narrow first release: identical checkout geometry only, one official checkout,
-- no legacy calibrated or local-module binding. Keep original clip zone/hash.
create function public.activate_pdv_official_same_checkout_profile(p_org uuid,p_camera uuid,p_profile uuid,p_binding uuid,p_expected_old_zone uuid)
returns table(camera_id uuid,active_profile_id uuid,active_version integer)
language plpgsql security invoker set search_path='' as $$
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
 if exists(select 1 from public.pdv_visual_calibrations c where c.organization_id=p_org and c.camera_id=p_camera and c.approved and c.revoked_at is null) then raise exception 'legacy_calibration_requires_review';end if;
 insert into public.pdv_legal_official_zone_history(binding_id,organization_id,camera_id,branch_code,terminal_id,zone_id) values(b.id,p_org,p_camera,b.branch_code,b.terminal_id,b.zone_id) on conflict do nothing;
 update public.pdv_legal_camera_bindings set zone_id=newz.id,updated_at=now() where id=b.id;
 if ob.target_zone_id is not null then update public.pdv_legal_official_branches set target_zone_id=newz.id,updated_at=now() where organization_id=p_org and branch_code=b.branch_code;end if;
 return query select a.camera_id,a.active_profile_id,a.active_version from public.activate_camera_profile(p_org,p_profile,null) a;
end $$;
revoke all on function public.activate_pdv_official_same_checkout_profile(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.activate_pdv_official_same_checkout_profile(uuid,uuid,uuid,uuid,uuid) to service_role;

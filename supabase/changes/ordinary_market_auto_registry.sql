-- CANDIDATE ONLY. Generate canonical migration using Supabase CLI before applying.
-- VM-scoped short leases, no plaintext broker credentials.
begin;
create table private.ordinary_auto_registry (
  camera_id uuid primary key references public.cameras(id) on delete cascade,
  installation_id uuid not null references private.cloud_assisted_installations(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  vm_id text not null,
  digest text not null unique check (digest ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null
);
alter table private.ordinary_auto_registry enable row level security;
revoke all on private.ordinary_auto_registry from public, anon, authenticated;
grant all on private.ordinary_auto_registry to service_role;

-- No name guessing. The active profile/zone contract is checked on profile
-- sync and ingestion. This view is authoritative for assignment/PDV exclusion.
create view private.ordinary_auto_candidates with (security_invoker=true) as
select i.id as installation_id,r.organization_id,r.agent_id,r.camera_id,j.vm_id
from private.cloud_assisted_installations i
join public.cloud_assisted_requests r on r.id=i.request_id
  and r.organization_id=i.organization_id and r.agent_id=i.agent_id
join public.agents a on a.id=r.agent_id and a.organization_id=r.organization_id
  and a.site_id=i.site_id and a.platform='linux' and a.status<>'disabled'
join public.cameras c on c.id=r.camera_id and c.organization_id=r.organization_id
  and c.site_id=i.site_id and c.pairing_status='paired'
join public.agent_cameras ac on ac.agent_id=a.id and ac.camera_id=c.id and ac.enabled
join public.camera_entitlements e on e.camera_id=c.id and e.organization_id=c.organization_id and e.monitoring_allowed
join lateral (
  select vm_id, result from private.cloud_provisioner_jobs
  where installation_id=i.id and request_id=r.id and organization_id=r.organization_id
    and operation='verify' and state='succeeded'
  order by finished_at desc,id desc limit 1
) j on j.result->>'runtimeActive'='true'
where i.verified_at is not null and r.state not in ('incompativel','aguardando')
  and not exists(select 1 from public.pdv_legal_camera_bindings b where b.camera_id=c.id)
  and not exists(select 1 from public.agent_pdv_terminals t where t.camera_id=c.id);
revoke all on private.ordinary_auto_candidates from public, anon, authenticated;
grant select on private.ordinary_auto_candidates to service_role;

create function public.ordinary_auto_candidate(p_org uuid,p_agent uuid,p_camera uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.ordinary_auto_candidates c
    where c.organization_id=p_org and c.agent_id=p_agent and c.camera_id=p_camera)
$$;
revoke all on function public.ordinary_auto_candidate(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.ordinary_auto_candidate(uuid,uuid,uuid) to service_role;

create function public.ordinary_auto_lookup(p_digest text,p_org uuid,p_agent uuid,p_camera uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('organizationId',r.organization_id,'agentId',r.agent_id,'cameraId',r.camera_id)
  from private.ordinary_auto_registry r
  join private.ordinary_auto_candidates c using(installation_id,organization_id,agent_id,camera_id,vm_id)
  where r.expires_at>now() and (
    (p_digest is not null and p_org is null and p_agent is null and p_camera is null and r.digest=p_digest)
    or (p_digest is null and r.organization_id=p_org and r.agent_id=p_agent and r.camera_id=p_camera))
  limit 1
$$;
revoke all on function public.ordinary_auto_lookup(text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.ordinary_auto_lookup(text,uuid,uuid,uuid) to service_role;

create function public.ordinary_auto_reconcile(p_vm text,p_nonce text,p_ready jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare x jsonb;
begin
  perform private.require_monitoria_service_role();
  perform private.consume_cloud_provisioner_nonce(p_vm,p_nonce);
  if jsonb_typeof(p_ready) is distinct from 'array' or jsonb_array_length(p_ready)>48 then
    raise exception 'invalid_request';
  end if;
  -- Serialize only this VM's reconciliation. A failed renewal expires rather
  -- than granting access to an unavailable station.
  perform pg_advisory_xact_lock(hashtextextended('ordinary-auto:'||p_vm,0));
  delete from private.ordinary_auto_registry r where r.vm_id=p_vm and not exists (
    select 1 from jsonb_array_elements(p_ready) j
    where j->>'cameraId'=r.camera_id::text and j->>'installationId'=r.installation_id::text
      and j->>'organizationId'=r.organization_id::text and j->>'agentId'=r.agent_id::text
      and j->>'digest'=r.digest);
  for x in select value from jsonb_array_elements(p_ready) loop
    insert into private.ordinary_auto_registry(camera_id,installation_id,organization_id,agent_id,vm_id,digest,expires_at)
      select c.camera_id,c.installation_id,c.organization_id,c.agent_id,c.vm_id,x->>'digest',now()+interval '180 seconds'
      from private.ordinary_auto_candidates c
      where c.vm_id=p_vm and c.installation_id=(x->>'installationId')::uuid
        and c.camera_id=(x->>'cameraId')::uuid and c.organization_id=(x->>'organizationId')::uuid
        and c.agent_id=(x->>'agentId')::uuid
      on conflict(camera_id) do update set digest=excluded.digest,expires_at=excluded.expires_at,
        vm_id=excluded.vm_id,installation_id=excluded.installation_id,agent_id=excluded.agent_id,organization_id=excluded.organization_id
      where ordinary_auto_registry.expires_at<=now() or (ordinary_auto_registry.vm_id=excluded.vm_id
        and ordinary_auto_registry.installation_id=excluded.installation_id
        and ordinary_auto_registry.agent_id=excluded.agent_id
        and ordinary_auto_registry.organization_id=excluded.organization_id);
  end loop;
  return coalesce((select jsonb_agg(jsonb_build_object('installationId',c.installation_id,
     'organizationId',c.organization_id,'agentId',c.agent_id,'cameraId',c.camera_id))
    from (select * from private.ordinary_auto_candidates where vm_id=p_vm order by camera_id limit 48) c),'[]'::jsonb);
end $$;
revoke all on function public.ordinary_auto_reconcile(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.ordinary_auto_reconcile(text,text,jsonb) to service_role;
commit;

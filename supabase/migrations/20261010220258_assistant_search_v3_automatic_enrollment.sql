-- Policy-based onboarding; still OFF. No historical backfill or production activation.
begin;
alter table private.assistant_embedding_control_v3 add column automatic_enrollment boolean not null default false;
create table private.assistant_search_preferences_v3 (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default true
);
alter table private.assistant_search_preferences_v3 enable row level security;
revoke all on private.assistant_search_preferences_v3 from public,anon,authenticated,service_role;
grant select on private.assistant_search_preferences_v3 to service_role;

-- Commercial eligibility is canonical; rollout never grants user authorization.
create function private.assistant_embedding_org_enabled_v3(p_organization_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.organizations o
    join private.assistant_embedding_control_v3 c on c.singleton
    where o.id=p_organization_id and c.enabled
      and (c.automatic_enrollment or o.id=any(c.organization_ids))
      and not exists(select 1 from private.assistant_search_preferences_v3 p where p.organization_id=o.id and not p.enabled)
      and private.assistant_service_access_allowed(o.id));
$$;
revoke all on function private.assistant_embedding_org_enabled_v3(uuid) from public,anon,authenticated;
grant execute on function private.assistant_embedding_org_enabled_v3(uuid) to service_role;

-- Private DEFINER bridges control/entitlement lookup only after member/MCP/MFA.
create function private.assistant_hybrid_rollout_snapshot_v3(p_organization_id uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
begin
  if (select auth.uid()) is null or not private.is_org_member(p_organization_id)
    or not public.current_session_meets_mfa_policy() then
    raise exception 'not_authorized' using errcode='42501'; end if;
  return private.assistant_embedding_org_enabled_v3(p_organization_id);
end; $$;
revoke all on function private.assistant_hybrid_rollout_snapshot_v3(uuid) from public,anon,service_role;
grant execute on function private.assistant_hybrid_rollout_snapshot_v3(uuid) to authenticated;
create function public.assistant_hybrid_rollout_v3(p_organization_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select private.assistant_hybrid_rollout_snapshot_v3(p_organization_id);
$$;
revoke all on function public.assistant_hybrid_rollout_v3(uuid) from public,anon,service_role;
grant execute on function public.assistant_hybrid_rollout_v3(uuid) to authenticated;

create or replace function private.assistant_embedding_event_changed_v3()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null or new.expires_at <= now() then
    delete from public.event_embeddings where event_id=new.id;
    delete from private.assistant_embedding_jobs_v3 where event_id=new.id;
    return new;
  end if;
  if tg_op='UPDATE' and old.assistant_embedding_hash is not distinct from new.assistant_embedding_hash
    and old.organization_id is not distinct from new.organization_id
    and old.expires_at is not distinct from new.expires_at
    and old.deleted_at is not distinct from new.deleted_at then return new; end if;
  delete from public.event_embeddings where event_id=new.id;
  if private.assistant_embedding_org_enabled_v3(new.organization_id) then
    insert into private.assistant_embedding_jobs_v3(event_id,organization_id,source_hash)
      values(new.id,new.organization_id,new.assistant_embedding_hash)
    on conflict(event_id) do update set organization_id=excluded.organization_id,
      source_hash=excluded.source_hash,status='queued',attempts=0,next_retry_at=now(),lease_token=null,lease_expires_at=null;
  else
    delete from private.assistant_embedding_jobs_v3 where event_id=new.id;
  end if;
  return new;
end; $$;

create or replace function public.assistant_claim_embedding_jobs_v3(p_limit integer default 16)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_control private.assistant_embedding_control_v3%rowtype; v_job record; v_rows jsonb='[]'; v_reserve integer; v_orgs uuid[];
begin
  select * into v_control from private.assistant_embedding_control_v3 where singleton for update;
  if not v_control.enabled then return v_rows; end if;
  if v_control.budget_day <> current_date then
    update private.assistant_embedding_control_v3 set budget_day=current_date,reserved_tokens=0 where singleton;
    v_control.reserved_tokens=0;
  end if;
  -- Invalid/expired sources are never submitted, even before retention cron runs.
  delete from public.event_embeddings b where not exists(select 1 from public.events e
    where e.id=b.event_id and e.deleted_at is null and e.expires_at>now());
  delete from private.assistant_embedding_jobs_v3 q where not exists(select 1 from public.events e
    where e.id=q.event_id and e.deleted_at is null and e.expires_at>now());
  update private.assistant_embedding_jobs_v3 set status='failed',lease_token=null,lease_expires_at=null
    where status='processing' and lease_expires_at<=now() and attempts>=3;
  select coalesce(array_agg(o.id),'{}'::uuid[]) into v_orgs from public.organizations o
    where private.assistant_embedding_org_enabled_v3(o.id);
  for v_job in
    select q.event_id,e.organization_id,e.assistant_embedding_hash,e.assistant_embedding_text
    from private.assistant_embedding_jobs_v3 q join public.events e on e.id=q.event_id
    where e.deleted_at is null and e.expires_at>now() and e.organization_id=any(v_orgs) and q.source_hash=e.assistant_embedding_hash
      and q.attempts<3 and ((q.status in ('queued','retry') and q.next_retry_at<=now())
      or (q.status='processing' and q.lease_expires_at<=now()))
    order by q.next_retry_at,q.event_id limit greatest(1,least(coalesce(p_limit,16),16))
    for update of q skip locked
  loop
    v_reserve=octet_length(v_job.assistant_embedding_text); -- conservative token upper bound
    exit when v_control.reserved_tokens+v_reserve>v_control.daily_token_limit;
    v_control.reserved_tokens=v_control.reserved_tokens+v_reserve;
    update private.assistant_embedding_jobs_v3 set status='processing',attempts=attempts+1,
      lease_token=gen_random_uuid(),lease_expires_at=now()+interval '90 seconds'
      where event_id=v_job.event_id;
    v_rows=v_rows || jsonb_build_array(jsonb_build_object('eventId',v_job.event_id,
      'organizationId',v_job.organization_id,'sourceHash',v_job.assistant_embedding_hash,
      'text',v_job.assistant_embedding_text,'leaseToken',(select lease_token from private.assistant_embedding_jobs_v3 where event_id=v_job.event_id)));
  end loop;
  update private.assistant_embedding_control_v3 set reserved_tokens=v_control.reserved_tokens where singleton;
  return v_rows;
end; $$;

create or replace function public.assistant_finish_embedding_job_v3(p_event_id uuid,p_lease_token uuid,p_source_hash text,p_embedding extensions.vector default null)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_event public.events%rowtype; v_job private.assistant_embedding_jobs_v3%rowtype;
begin
  if not exists(select 1 from private.assistant_embedding_control_v3 c join private.assistant_embedding_jobs_v3 j on private.assistant_embedding_org_enabled_v3(j.organization_id)
    where c.singleton and c.enabled and j.event_id=p_event_id) then return false; end if;
  -- Lock ordering agrees with event update triggers; no stale overwrite after edits.
  select * into v_event from public.events where id=p_event_id for update;
  -- Recheck after any source-lock wait, then hold a shared control lock until
  -- commit. A stop/removal committed during that wait prevents publishing.
  perform 1 from private.assistant_embedding_control_v3
    where singleton and enabled and private.assistant_embedding_org_enabled_v3(v_event.organization_id) for share;
  if not found then return false; end if;
  select * into v_job from private.assistant_embedding_jobs_v3 where event_id=p_event_id for update;
  if not found or v_job.status<>'processing' or v_job.lease_token is distinct from p_lease_token
    or v_job.lease_expires_at<=now() or v_job.source_hash<>p_source_hash
    or v_event.assistant_embedding_hash<>p_source_hash or v_event.deleted_at is not null
    or v_event.expires_at<=now() then return false; end if;
  if p_embedding is null then
    update private.assistant_embedding_jobs_v3 set status=case when attempts>=3 then 'failed' else 'retry' end,
      next_retry_at=now()+make_interval(secs=>least(3600,30*power(2,attempts)::integer)),lease_token=null,lease_expires_at=null
      where event_id=p_event_id;
    return false;
  end if;
  if extensions.vector_dims(p_embedding)<>768 then raise exception 'embedding_dimensions_invalid'; end if;
  insert into public.event_embeddings(event_id,organization_id,model,dimensions,embedding,source_hash,text_version,source_updated_at,expires_at)
    values(p_event_id,v_event.organization_id,'text-embedding-3-small',768,p_embedding,p_source_hash,1,v_event.updated_at,v_event.expires_at)
  on conflict(event_id) do update set organization_id=excluded.organization_id,model=excluded.model,dimensions=excluded.dimensions,
    embedding=excluded.embedding,source_hash=excluded.source_hash,text_version=excluded.text_version,
    source_updated_at=excluded.source_updated_at,expires_at=excluded.expires_at,created_at=now();
  update private.assistant_embedding_jobs_v3 set status='done',lease_token=null,lease_expires_at=null where event_id=p_event_id;
  return true;
end; $$;

create or replace function public.assistant_enqueue_embedding_backfill_v3(p_organization_id uuid,p_from timestamptz,p_to timestamptz,p_limit integer default 100)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  if not exists(select 1 from private.assistant_embedding_control_v3 where singleton and enabled and backfill_enabled and private.assistant_embedding_org_enabled_v3(p_organization_id)) then
    raise exception 'embedding_backfill_disabled'; end if;
  if p_from is null or p_to is null or p_to<=p_from then raise exception 'invalid_period'; end if;
  insert into private.assistant_embedding_jobs_v3(event_id,organization_id,source_hash)
    select e.id,e.organization_id,e.assistant_embedding_hash from public.events e
    where e.organization_id=p_organization_id and e.started_at>=p_from and e.started_at<p_to
      and e.deleted_at is null and e.expires_at>now()
      and not exists(select 1 from private.assistant_embedding_jobs_v3 q where q.event_id=e.id)
      and not exists(select 1 from public.event_embeddings b where b.event_id=e.id and b.source_hash=e.assistant_embedding_hash and b.text_version=1)
    order by e.started_at,e.id limit greatest(1,least(coalesce(p_limit,100),100)) on conflict do nothing;
  get diagnostics v_count=row_count; return v_count;
end; $$;


commit;

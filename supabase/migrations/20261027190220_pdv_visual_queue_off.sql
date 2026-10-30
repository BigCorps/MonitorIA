-- OFF por padrão; nenhum cron, segredo ou ativação de produção.
begin;
create table public.pdv_visual_pilot_gates (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default false
);
create table public.pdv_visual_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  session_id uuid not null references public.operational_sessions(id) on delete cascade,
  camera_id uuid not null references public.cameras(id) on delete cascade,
  revision integer not null check (revision between 1 and 1000),
  input_digest text not null check (input_digest ~ '^[a-f0-9]{64}$'),
  state text not null default 'pending' check (state in ('pending','leased','done','exhausted')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  lease_token uuid,
  leased_until timestamptz,
  deadline timestamptz not null,
  result_reason text check (result_reason in ('video_gap','clock_uncertainty','model_not_homologated','processing_failed','deadline')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,session_id,revision),
  check ((state='leased')=(lease_token is not null and leased_until is not null)),
  check ((state='done')=(result_reason is not null))
);
create index pdv_visual_jobs_claim_idx on public.pdv_visual_jobs(organization_id,created_at,id) where state in ('pending','leased');
create unique index pdv_visual_one_active_org_idx on public.pdv_visual_jobs(organization_id) where state='leased';
alter table public.pdv_visual_pilot_gates enable row level security;
alter table public.pdv_visual_jobs enable row level security;
revoke all on public.pdv_visual_pilot_gates,public.pdv_visual_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.pdv_visual_pilot_gates,public.pdv_visual_jobs to service_role;

-- Chamada somente após validação server-side do vínculo, consentimento e evidência.
create function public.pdv_visual_enqueue(p_org uuid,p_session uuid,p_camera uuid,p_revision integer,p_digest text,p_deadline timestamptz)
returns uuid language plpgsql security invoker set search_path='' as $fn$
declare job_id uuid; existing_digest text;
begin
  if p_org is null or p_session is null or p_camera is null or p_revision is null or p_digest is null or p_deadline is null
     or p_revision not between 1 and 1000 or p_digest !~ '^[a-f0-9]{64}$' or p_deadline<=clock_timestamp()
     or p_deadline>clock_timestamp()+interval '24 hours' then return null; end if;
  perform 1 from public.pdv_visual_pilot_gates g where g.organization_id=p_org and g.enabled for update;
  if not found then return null; end if;
  if not exists(select 1 from public.operational_sessions s where s.id=p_session and s.organization_id=p_org and s.camera_id=p_camera and s.ended_at is not null)
     or not exists(select 1 from public.cameras c where c.id=p_camera and c.organization_id=p_org)
     then return null; end if;
  select id,input_digest into job_id,existing_digest from public.pdv_visual_jobs
    where organization_id=p_org and session_id=p_session and revision=p_revision and camera_id=p_camera;
  if found then
    if existing_digest is distinct from p_digest then return null; end if;
    return job_id;
  end if;
  if (select count(*) from public.pdv_visual_jobs j where j.organization_id=p_org and j.state in ('pending','leased'))>=100
     or (select count(*) from public.pdv_visual_jobs j where j.organization_id=p_org and j.session_id=p_session)>=3 then return null; end if;
  insert into public.pdv_visual_jobs(organization_id,session_id,camera_id,revision,input_digest,deadline)
    values(p_org,p_session,p_camera,p_revision,p_digest,p_deadline)
    on conflict (organization_id,session_id,revision) do nothing;
  select id,input_digest into job_id,existing_digest from public.pdv_visual_jobs
    where organization_id=p_org and session_id=p_session and revision=p_revision and camera_id=p_camera;
  if existing_digest is distinct from p_digest then return null; end if;
  return job_id;
end $fn$;

create function public.pdv_visual_claim(p_org uuid,p_lease_seconds integer)
returns table(job_id uuid,token uuid,session_id uuid,camera_id uuid,input_digest text,deadline timestamptz)
language plpgsql security invoker set search_path='' as $fn$
declare selected uuid; now_at timestamptz;
begin
  if p_org is null or p_lease_seconds is null or p_lease_seconds not between 30 and 300 then return; end if;
  perform 1 from public.pdv_visual_pilot_gates where organization_id=p_org and enabled for update;
  if not found then return; end if;
  now_at:=clock_timestamp();
  update public.pdv_visual_jobs j set state='exhausted',lease_token=null,leased_until=null,updated_at=now_at
   where j.organization_id=p_org and j.state in ('pending','leased') and (j.deadline<=now_at or (j.state='leased' and j.leased_until<=now_at and j.attempts>=3));
  update public.pdv_visual_jobs j set state='pending',lease_token=null,leased_until=null,updated_at=now_at
   where j.organization_id=p_org and j.state='leased' and j.leased_until<=now_at and j.attempts<3;
  update public.pdv_visual_jobs j set state='exhausted',updated_at=now_at
   where j.organization_id=p_org and j.state='pending' and
    (select coalesce(sum(other.attempts),0) from public.pdv_visual_jobs other
      where other.organization_id=j.organization_id and other.session_id=j.session_id)>=3;
  if exists(select 1 from public.pdv_visual_jobs j where j.organization_id=p_org and j.state='leased') then return; end if;
  select j.id into selected from public.pdv_visual_jobs j where j.organization_id=p_org and j.state='pending' and j.deadline>now_at
    order by j.created_at,j.id for update skip locked limit 1;
  if selected is null then return; end if;
  return query update public.pdv_visual_jobs j set state='leased',lease_token=gen_random_uuid(),
    leased_until=least(now_at+make_interval(secs=>p_lease_seconds),j.deadline),attempts=j.attempts+1,updated_at=now_at
    where j.id=selected returning j.id,j.lease_token,j.session_id,j.camera_id,j.input_digest,j.deadline;
end $fn$;

-- Resultado sempre inconclusivo; token obsoleto ou prazo vencido nunca grava.
create function public.pdv_visual_finish(p_org uuid,p_job uuid,p_token uuid,p_reason text)
returns boolean language plpgsql security invoker set search_path='' as $fn$
begin
  if p_reason is null or p_reason not in ('video_gap','clock_uncertainty','model_not_homologated','processing_failed','deadline') then return false; end if;
  update public.pdv_visual_jobs j set state='done',lease_token=null,leased_until=null,result_reason=p_reason,updated_at=clock_timestamp()
    where j.organization_id=p_org and j.id=p_job and j.state='leased' and j.lease_token=p_token
      and j.leased_until>clock_timestamp() and j.deadline>clock_timestamp()
      and exists(select 1 from public.pdv_visual_pilot_gates g where g.organization_id=p_org and g.enabled);
  return found;
end $fn$;
revoke all on function public.pdv_visual_enqueue(uuid,uuid,uuid,integer,text,timestamptz) from public,anon,authenticated;
revoke all on function public.pdv_visual_claim(uuid,integer) from public,anon,authenticated;
revoke all on function public.pdv_visual_finish(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.pdv_visual_enqueue(uuid,uuid,uuid,integer,text,timestamptz) to service_role;
grant execute on function public.pdv_visual_claim(uuid,integer) to service_role;
grant execute on function public.pdv_visual_finish(uuid,uuid,uuid,text) to service_role;
commit;

-- Preparação OFF. Não aplicar automaticamente em produção.
begin;
alter table public.pdv_visual_jobs add column retry_after timestamptz not null default '-infinity';
create or replace function public.pdv_visual_claim(p_org uuid,p_lease_seconds integer)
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
  select j.id into selected from public.pdv_visual_jobs j where j.organization_id=p_org and j.state='pending' and j.deadline>now_at and j.retry_after<=now_at
    order by j.created_at,j.id for update skip locked limit 1;
  if selected is null then return; end if;
  return query update public.pdv_visual_jobs j set state='leased',lease_token=gen_random_uuid(),
    leased_until=least(now_at+make_interval(secs=>p_lease_seconds),j.deadline),attempts=j.attempts+1,updated_at=now_at
    where j.id=selected returning j.id,j.lease_token,j.session_id,j.camera_id,j.input_digest,j.deadline;
end $fn$;


create function public.pdv_visual_retry(p_org uuid,p_job uuid,p_token uuid)
returns boolean language plpgsql security invoker set search_path='' as $fn$
begin
  update public.pdv_visual_jobs j set state=case when j.attempts>=3 then 'exhausted' else 'pending' end,
    lease_token=null,leased_until=null,retry_after=clock_timestamp()+make_interval(secs=>least(60,2*j.attempts)),updated_at=clock_timestamp()
    where j.organization_id=p_org and j.id=p_job and j.state='leased' and j.lease_token=p_token
      and j.leased_until>clock_timestamp() and j.deadline>clock_timestamp()
      and exists(select 1 from public.pdv_visual_pilot_gates g where g.organization_id=p_org and g.enabled);
  return found;
end $fn$;
revoke all on function public.pdv_visual_retry(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_visual_retry(uuid,uuid,uuid) to service_role;
commit;

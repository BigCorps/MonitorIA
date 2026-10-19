-- Gates OFF. Aplicar SOMENTE após aprovação e QA em Preview.
-- Uma câmera online/monitorando inicia consulta a partir deste instante,
-- nunca importa histórico anterior só porque havia credenciais cadastradas.
begin;

alter table public.pdv_legal_sync_checkpoints
  add column if not exists activation_started_at timestamptz null;

-- Um terminal só pode pertencer a uma câmera por organização/filial.
-- Não afeta outras organizações ou câmeras sem PDV.
create unique index if not exists pdv_legal_one_camera_per_terminal
  on public.pdv_legal_camera_bindings(
    organization_id,branch_code,upper(terminal_id)
  ) where status='draft';

create or replace function public.pdv_legal_begin_live_sync(
  p_organization_id uuid,p_branch_code text
) returns timestamptz
language plpgsql security invoker set search_path=''
as $pdv$
declare
  started timestamptz;
  now_at timestamptz:=clock_timestamp();
begin
  if p_organization_id is null or p_branch_code is null
     or length(p_branch_code) not between 1 and 30 then return null; end if;
  if not exists (
    select 1
    from public.pdv_legal_camera_bindings b
    join public.cameras c on c.id=b.camera_id
       and c.organization_id=b.organization_id
    join public.camera_entitlements ce on ce.camera_id=b.camera_id
       and ce.organization_id=b.organization_id
    join public.pdv_legal_connections conn on conn.organization_id=b.organization_id
    join public.pdv_legal_read_budgets q on q.organization_id=b.organization_id
    where b.organization_id=p_organization_id and b.branch_code=p_branch_code
      and b.status='draft' and conn.status='paused' and q.enabled=true
      and c.status::text='online' and c.pairing_status='paired'
      and c.operational_access_enabled=true and ce.monitoring_allowed=true
      and (ce.capture_ends_at is null or ce.capture_ends_at>now_at)
      and c.last_seen_at between now_at-interval '3 minutes'
                             and now_at+interval '30 seconds'
      and 1 = (
        select count(*) from public.pdv_legal_camera_bindings other
        where other.organization_id=b.organization_id
          and other.branch_code=b.branch_code
          and upper(other.terminal_id)=upper(b.terminal_id)
          and other.status='draft'
      )
  ) then return null; end if;

  insert into public.pdv_legal_sync_checkpoints(
    organization_id,branch_code,status,activation_started_at
  ) values (p_organization_id,p_branch_code,'enabled',now_at)
  on conflict (organization_id,branch_code) do nothing;

  update public.pdv_legal_sync_checkpoints
  set status='enabled',
      activation_started_at=coalesce(activation_started_at,now_at),
      updated_at=now_at
  where organization_id=p_organization_id and branch_code=p_branch_code
    and status in ('paused','enabled')
  returning activation_started_at into started;
  return started;
end;
$pdv$;

revoke all on function public.pdv_legal_begin_live_sync(uuid,text)
  from public,anon,authenticated;
grant execute on function public.pdv_legal_begin_live_sync(uuid,text)
  to service_role;
commit;

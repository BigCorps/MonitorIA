
create or replace function private.monitoria_trial_intensive_showcase_v1()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  -- The paid subscription remains independent: only trial selections change.
  if tg_table_name = 'trial_runs' then
    if new.status::text in ('draft','ready','running','capture_completed','exploration') then
      new.selected_plan_code := 'intensive';
    end if;
  elsif tg_table_name = 'trial_run_cameras' then
    if new.status::text <> 'removed' then
      new.selected_plan_code := 'intensive';
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists trial_runs_intensive_showcase_v1 on public.trial_runs;
create trigger trial_runs_intensive_showcase_v1
before insert or update of selected_plan_code, status
on public.trial_runs
for each row
execute function private.monitoria_trial_intensive_showcase_v1();

drop trigger if exists trial_run_cameras_intensive_showcase_v1 on public.trial_run_cameras;
create trigger trial_run_cameras_intensive_showcase_v1
before insert or update of selected_plan_code, status
on public.trial_run_cameras
for each row
execute function private.monitoria_trial_intensive_showcase_v1();

-- Align pending and active tests, leaving historical completed/paid records intact.
update public.trial_runs
set selected_plan_code = 'intensive', updated_at = now()
where status::text in ('draft','ready','running')
  and selected_plan_code is distinct from 'intensive';

update public.trial_run_cameras participant
set selected_plan_code = 'intensive', updated_at = now()
from public.trial_runs trial
where participant.trial_run_id = trial.id
  and trial.status::text in ('draft','ready','running')
  and participant.status::text <> 'removed'
  and participant.selected_plan_code is distinct from 'intensive';

-- An active trial camera needs the matching capture cadence and Agent settings.
-- Paid cameras are excluded by the existing trial lifecycle and subscription checks.
update public.cameras camera
set analysis_plan_code = 'intensive', updated_at = now()
where camera.analysis_plan_code is distinct from 'intensive'
  and exists (
    select 1 from public.trial_runs trial
    where trial.organization_id = camera.organization_id
      and trial.status::text = 'running'
      and trial.capture_started_at <= now()
      and trial.capture_ends_at > now()
      and (
        trial.camera_id = camera.id
        or exists (
          select 1 from public.trial_run_cameras participant
          where participant.trial_run_id = trial.id
            and participant.organization_id = trial.organization_id
            and participant.camera_id = camera.id
            and participant.status::text = 'running'
        )
      )
  )
  and not exists (
    select 1 from public.camera_subscriptions paid
    where paid.camera_id = camera.id
      and (
        (paid.status = 'active' and paid.current_period_end > now())
        or (paid.status = 'grace_period' and paid.grace_ends_at > now())
      )
  );

-- Staged contract. Keep outside supabase/migrations until the versioned
-- entitlement/activation path and its production rollout are approved.
begin;

alter table public.trial_runs
  drop constraint trial_runs_duration_minutes_check,
  drop constraint trial_runs_mode_contract_check,
  add constraint trial_runs_duration_minutes_check
    check (duration_minutes in (60, 1440, 10080)),
  add constraint trial_runs_mode_contract_check
    check (
      (trial_version <> 3 and (
        (trial_mode = 'self_service' and duration_minutes = 1440 and max_cameras = 1)
        or (trial_mode = 'sales_assisted' and duration_minutes = 60 and max_cameras between 1 and 6)
      ))
      or (
        trial_version = 3
        and trial_mode = 'self_service'
        and duration_minutes = 10080
        and max_cameras = 1
        and selected_plan_code is not distinct from 'intensive'
        and vip_project_id is null
        and sales_invite_id is null
        and (
          (capture_started_at is null and capture_ends_at is null and status in ('draft', 'ready'))
          or (
            status not in ('draft', 'ready')
            and capture_started_at is not null
            and capture_ends_at is not null
            and capture_ends_at = capture_started_at + interval '168 hours'
            and (status <> 'running' or camera_id is not null)
          )
        )
      )
    );

commit;

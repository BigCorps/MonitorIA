-- Camada de integridade para o teste Standard autonômo multicâmera.
-- O próprio banco impede que uma RPC antiga transforme o trial de 60 min
-- em captura de 24 horas ou altere seu vínculo/plano após a escolha.
-- Regra restrita aos trials novos marcados pela escolha Standard.
alter table public.trial_runs
  add constraint trial_runs_standard_multicamera_contract_v1
  check (
    metadata->>'standardTrial' is distinct from 'multicamera_60m'
    or (
      trial_mode = 'sales_assisted'
      and duration_minutes = 60
      and max_cameras = 6
      and selected_plan_code = 'intensive'
      and sales_invite_id is null
      and vip_project_id is null
      and (
        capture_started_at is null
        or capture_ends_at is null
        or capture_ends_at = capture_started_at + interval '60 minutes'
      )
    )
  );

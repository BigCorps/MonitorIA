alter table public.pdv_local_inference_workers add column if not exists dashboard_preview_enabled boolean not null default false;
comment on column public.pdv_local_inference_workers.dashboard_preview_enabled is 'Explicit per-installation opt-in for customer-facing preliminary local analysis. Does not enable alerts, official counts or paid analysis.';

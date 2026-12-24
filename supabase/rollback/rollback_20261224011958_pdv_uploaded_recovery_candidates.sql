-- Reconciliation can fall back to the previous listing on PGRST202.
drop function if exists public.pdv_uploaded_recovery_candidates_v1(uuid,jsonb);

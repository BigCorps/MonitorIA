-- Candidato isolado. Fora das migrations. Uma instrução por vez, sem transação
-- explícita, após aprovação. Verificar pg_index.indisvalid após cada criação.
CREATE INDEX CONCURRENTLY monitoria_verify_jobs_role_month_idx
 ON public.analysis_jobs (organization_id, camera_id, started_at) INCLUDE (id)
 WHERE jsonb_path_exists(coalesce(model_chain,'[]'::jsonb),'$[*] ? (@.role == "verifier" || @.role == "escalation")');

CREATE INDEX CONCURRENTLY monitoria_verify_cost_month_idx
 ON public.usage_events (organization_id, camera_id, created_at) INCLUDE (estimated_cost_usd)
 WHERE coalesce(metadata->>'role','') <> 'ab_candidate';

CREATE INDEX CONCURRENTLY monitoria_verify_cost_role_idx
 ON public.usage_events (organization_id, camera_id, created_at) INCLUDE (estimated_cost_usd)
 WHERE metadata->>'role' IN ('verifier','escalation');

-- Read-only aggregates. Never selects prompts, scene text, evidence or user IDs.
-- Run through an authorized administrative SQL connection; no public RPC grant.
select date_trunc('day',created_at) as day,
  count(*) as queries,
  percentile_cont(0.50) within group(order by (metadata->'assistant_search_v3'->>'latencyMs')::numeric) as p50_ms,
  percentile_cont(0.95) within group(order by (metadata->'assistant_search_v3'->>'latencyMs')::numeric) as p95_ms,
  sum((metadata->'assistant_search_v3'->>'semanticTimeout')::integer) as semantic_timeouts,
  sum((metadata->'assistant_search_v3'->>'providerUnavailable')::integer) as provider_fallbacks,
  sum((metadata->'assistant_search_v3'->>'noResult')::integer) as empty_searches,
  sum((metadata->'assistant_search_v3'->>'noEmbeddings')::integer) as missing_embedding_scopes,
  sum(estimated_cost_usd) as estimated_total_ai_cost_usd,
  sum((metadata->>'embedding_cost_usd')::numeric) as estimated_query_embedding_cost_usd
from public.usage_events
where created_at>=now()-interval '7 days' and metadata->>'purpose'='assistant_query_v2'
  and metadata->'assistant_search_v3'->>'version'='3'
group by 1 order by 1;

select enabled,backfill_enabled,automatic_enrollment,cardinality(organization_ids) as canary_organizations,
  daily_token_limit,budget_day,reserved_tokens
from private.assistant_embedding_control_v3;
select count(*) as currently_eligible_organizations from public.organizations
where private.assistant_embedding_org_enabled_v3(id);
select status,count(*) as jobs,min(next_retry_at) as next_due from private.assistant_embedding_jobs_v3 group by status;
-- CPU/connection/spill/request usage must additionally be checked in the native
-- Supabase/Vercel monitoring; these counters do not estimate compute billing.

-- Allow the authorized temporal vision pilot to persist OpenAI usage while
-- preserving the historical DeepInfra results. Does not alter RLS, roles,
-- fences, timing, sessions or automatic reconciliation flags.
CREATE OR REPLACE FUNCTION public.pdv_temporal_commit(p_org uuid, p_session uuid, p_digest text, p_token uuid, p_visual jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s record;
begin
 select * into s from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session and digest=p_digest for update;
 if not found or s.state<>'leased' or s.lease_token is distinct from p_token or s.leased_until<=clock_timestamp() or s.expires_at<=clock_timestamp() then return false;end if;
 if not exists(select 1 from public.pdv_temporal_gates where organization_id=p_org and enabled) then return false;end if;
 if jsonb_typeof(p_visual) is distinct from 'object' or p_visual->'version' is distinct from '1'::jsonb or p_visual->>'digest' is distinct from p_digest or p_visual->'sequence' is distinct from s.sequence or jsonb_typeof(p_visual->'analysis') is distinct from 'object' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual) k where k not in ('version','digest','sequence','analysis','zoneContext')) then return false;end if;
 if jsonb_typeof(p_visual->'zoneContext') is distinct from 'object' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual->'zoneContext') k where k not in ('version','profileId','zoneId','polygonHash')) then return false;end if;
 if p_visual->'zoneContext'->'version' is distinct from '1'::jsonb or p_visual->'zoneContext'->>'zoneId' is distinct from s.sequence->>'zoneId'
 or p_visual->'zoneContext'->>'profileId' is null or p_visual->'zoneContext'->>'profileId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
 or p_visual->'zoneContext'->>'polygonHash' is null or p_visual->'zoneContext'->>'polygonHash' !~ '^[a-f0-9]{64}$' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual->'analysis') k where k not in ('status','result','reason','usage')) or (p_visual->'analysis'->>'status' is null or p_visual->'analysis'->>'status' not in ('completed','inconclusive')) then return false;end if;
 if jsonb_typeof(p_visual->'analysis'->'usage') is distinct from 'object' then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_visual->'analysis'->'usage') k where k not in ('status','provider','model','responseId','inputTokens','cachedInputTokens','outputTokens','latencyMs','providerCalls','estimatedCostUsd')) then return false;end if;
 if (p_visual->'analysis'->'usage'->>'provider' is distinct from 'deepinfra' and p_visual->'analysis'->'usage'->>'provider' is distinct from 'openai') or (p_visual->'analysis'->'usage'->>'status' is null or p_visual->'analysis'->'usage'->>'status' not in ('known','unknown')) then return false;end if;
 update public.pdv_temporal_sessions set state='done',visual=p_visual,lease_token=null,leased_until=null,updated_at=clock_timestamp() where organization_id=p_org and session_id=p_session;return true;
end $function$;

REVOKE ALL ON FUNCTION public.pdv_temporal_commit(uuid,uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_temporal_commit(uuid,uuid,text,uuid,jsonb) TO service_role;

import { readFileSync } from 'node:fs';
const sql = (file: string) => readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8');
function definition(file: string, name: string) {
  const source = sql(file), start = source.indexOf(`create or replace function ${name}(`);
  if (start < 0) throw Error(`Missing fixture function: ${name}`);
  return source.slice(start, source.indexOf('\n$$;', start) + 4);
}
/** Complete the historical minimal fixture to execute BOTH existing start RPCs.
 * No trial start logic is copied/stubbed: it comes from the canonical migrations. */
export const trialFlowFixture = `
create type public.organization_role as enum ('owner','admin','viewer');
create function private.has_org_role(o uuid,r public.organization_role[]) returns boolean language sql security definer set search_path='' as $$select exists(select 1 from public.organization_members where organization_id=o and user_id=auth.uid() and role=any(r::text[]))$$;
alter table auth.users add column if not exists email_confirmed_at timestamptz default now();
alter table public.cameras add column if not exists updated_at timestamptz default now(),add column if not exists source_kind text default 'live_camera';
${['visual_state_enabled','short_memory_enabled','operational_sessions_enabled','routine_intelligence_enabled','process_intelligence_enabled','staff_profile_intelligence_enabled','health_intelligence_enabled','vehicle_memory_enabled'].map(c=>`alter table public.cameras add column if not exists ${c} boolean default true;`).join('\n')}
${['ready_at','capture_started_at','capture_ends_at','exploration_ends_at','purge_after','capture_completed_at','expired_at','converted_at','purged_at','last_readiness_check_at','updated_at'].map(c=>`alter table public.trial_runs add column if not exists ${c} timestamptz;`).join('\n')}
alter table public.trial_runs add column if not exists selected_plan_code text default 'standard',add column if not exists interactions_used integer default 0,add column if not exists readiness_snapshot jsonb default '{}',add column if not exists status_reason text,add column if not exists interaction_limit integer default 20,add column if not exists trial_mode text default 'standard',add column if not exists duration_minutes integer default 60,add column if not exists max_cameras integer default 6;
alter table public.trial_run_cameras add column if not exists id uuid default gen_random_uuid(),add column if not exists trial_run_id uuid,add column if not exists organization_id uuid,add column if not exists selected_plan_code text,add column if not exists status text default 'selected',add column if not exists ready_at timestamptz,add column if not exists capture_started_at timestamptz,add column if not exists capture_ends_at timestamptz,add column if not exists capture_completed_at timestamptz,add column if not exists readiness_snapshot jsonb default '{}',add column if not exists status_reason text,add column if not exists created_at timestamptz default now(),add column if not exists updated_at timestamptz;
alter table public.trial_device_fingerprints add column if not exists trial_run_id uuid,add column if not exists metadata jsonb default '{}',add column if not exists last_seen_at timestamptz;
create table public.billing_accounts(organization_id uuid primary key,entitlement_enforcement_enabled boolean default false,updated_at timestamptz);
create table public.assistant_allowances(id uuid default gen_random_uuid(),organization_id uuid,source text,source_reference_id uuid,period_start timestamptz,period_end timestamptz,included_interactions integer,used_interactions integer,expires_at timestamptz,updated_at timestamptz,unique(organization_id,source,period_start));
alter table public.cameras enable row level security;
grant select,update on public.cameras to authenticated;
create policy fixture_camera_member on public.cameras for select to authenticated using(private.is_org_member(organization_id));
create policy fixture_camera_update on public.cameras for update to authenticated using(private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role])) with check(private.has_org_role(organization_id,array['owner'::public.organization_role,'admin'::public.organization_role]));
create policy monitoria_require_mfa on public.cameras as restrictive for all to authenticated using(public.current_session_meets_mfa_policy()) with check(public.current_session_meets_mfa_policy());
${definition('20260731233330_commercial_foundation_functions.sql','private.monitoria_billing_manager')}
${definition('20260921140959_source_kind_runtime_separation.sql','private.apply_monitoria_included_intelligence_v1')}
create trigger cameras_apply_included_intelligence before insert or update of analysis_plan_code on public.cameras for each row execute function private.apply_monitoria_included_intelligence_v1();
${definition('20260801184312_trial_prepare_and_start.sql','public.start_monitoria_trial')}
${definition('20260816195439_sales_assisted_trial_flow.sql','private.assert_sales_trial_organization_eligibility')}
${definition('20260816195439_sales_assisted_trial_flow.sql','private.assert_sales_trial_camera_eligibility')}
${definition('20260816195439_sales_assisted_trial_flow.sql','public.start_sales_monitoria_trial')}
revoke all on function public.start_monitoria_trial(uuid),public.start_sales_monitoria_trial(uuid) from public,anon;
grant execute on function public.start_monitoria_trial(uuid),public.start_sales_monitoria_trial(uuid) to authenticated;
`;

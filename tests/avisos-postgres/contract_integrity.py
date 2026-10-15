"""No remote DSN. Shared-body drift rolls the ENTIRE migration back."""
from pathlib import Path
from financial_regressions import sql,ok
import json
root=Path(__file__).resolve().parents[2]
migration=(root/'supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql').read_text()
def snapshot():return ok("select json_agg(json_build_array(n.nspname,p.proname,md5(p.prosrc)) order by n.nspname,p.proname)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('private','public') and p.proname in ('reserve_assistant_interaction','complete_assistant_interaction','release_assistant_interaction','assistant_balance_snapshot','expire_assistant_reservations','process_assistant_credit_expirations')")
before=snapshot();history=ok("select md5(string_agg(row_to_json(d)::text,chr(10) order by id)) from aviso_dispatches d")
changed="""create or replace function private.release_assistant_interaction(p_usage_event_id uuid,p_reason text default 'request_failed',p_metadata jsonb default '{}'::jsonb) returns boolean language plpgsql security definer set search_path='' as $$begin return false;end;$$;"""
p=sql('begin;'+changed+migration+'rollback;')
assert p.returncode!=0 and 'assistant_contract_drift:private.release_assistant_interaction' in p.stderr,p.stderr
assert before==snapshot()
assert history==ok("select md5(string_agg(row_to_json(d)::text,chr(10) order by id)) from aviso_dispatches d")
for role in ['anon','authenticated']:
 p=sql(f"set role {role};select private.aviso_credit_is_held(gen_random_uuid())")
 assert p.returncode!=0 and 'permission denied' in p.stderr,p.stderr
print('PASS: exact shared-contract drift aborts full migration, preserving functions and populated history; browser roles cannot call hold helper')

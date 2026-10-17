#!/usr/bin/env bash
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
here="$root/tests/avisos-postgres"
sha256sum "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql" "$root/supabase/migrations/20261015232500_avisos_durable_backend_off.sql" "$root/supabase/migrations/20261015232501_avisos_active_rules_operational_gate.sql"
container=monitoria-pr33-reaudit-pg17
if docker container inspect "$container" >/dev/null 2>&1; then echo 'Refusing to overwrite existing container' >&2; exit 1; fi
trap 'docker rm -f "$container" >/dev/null' EXIT
docker run -d --name "$container" --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94 >/dev/null
# Docker's postgres entrypoint starts a TEMPORARY server during initdb, then shuts
# it down before the final daemon starts. pg_isready can report that temporary
# server as healthy. Require two successful SQL roundtrips separated by 2s.
ready=0
for attempt in $(seq 1 60); do
 if docker exec "$container" psql -X -qAt -U postgres -c 'select 1' 2>/dev/null | grep -qx 1; then
  sleep 2
  if docker exec "$container" psql -X -qAt -U postgres -c 'select 1' 2>/dev/null | grep -qx 1; then
   ready=1; break
  fi
 fi
 sleep .5
done
if [ "$ready" != 1 ]; then
 echo 'PostgreSQL 17 did not reach stable startup' >&2
 docker logs "$container" 2>&1 | tail -40 >&2
 exit 1
fi
docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$here/production-subset-schema.sql"
# A second local database proves both regressions fail against the approved old version.
docker exec "$container" pg_dump -U postgres -Fc -f /tmp/baseline.dump postgres
docker exec "$container" createdb -U postgres baseline
docker exec "$container" pg_restore -U postgres -d baseline --single-transaction --exit-on-error /tmp/baseline.dump
docker exec -i "$container" psql -X -q -U postgres -d baseline -v ON_ERROR_STOP=1 --single-transaction < "$here/baseline-phase2.sql"
AVISOS_TEST_DATABASE=baseline python3 "$here/financial_regressions.py" --expect-baseline-failures
# COMPLETE pending migration, unchanged, one connection/transaction with bounded DDL waits.
{ printf "BEGIN;SET LOCAL lock_timeout='2s';SET LOCAL statement_timeout='5s';\n"; cat "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql"; printf '\nROLLBACK;\n'; } | docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regclass('public.aviso_rules') is null")" = t ]
for repeat in 1 2; do
 docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql"
done
python3 "$here/regressions.py"
python3 "$here/financial_regressions.py"
python3 "$here/commercial_compatibility.py"
python3 "$here/contract_integrity.py"
before="$(docker exec "$container" psql -X -qAt -U postgres -c "select md5(coalesce(string_agg(row_to_json(d)::text, chr(10) order by id), '')) from public.aviso_dispatches d")"
docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql"
after="$(docker exec "$container" psql -X -qAt -U postgres -c "select md5(coalesce(string_agg(row_to_json(d)::text, chr(10) order by id), '')) from public.aviso_dispatches d")"
[ "$before" = "$after" ]
echo 'Complete migration rollback, repeat and populated history integrity: PASS'
# New backend dependencies are explicit synthetic extensions, not a silent full-clone claim.
docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$here/backend-dependencies.sql"
backend="$root/supabase/migrations/20261015232500_avisos_durable_backend_off.sql"
activation="$root/supabase/migrations/20261015232501_avisos_active_rules_operational_gate.sql"
{ printf "BEGIN;SET LOCAL lock_timeout='2s';SET LOCAL statement_timeout='5s';\n";cat "$backend";printf '\nROLLBACK;\n'; } | docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regclass('private.aviso_outbox') is null")" = t ]
for repeat in 1 2; do
 docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$backend"
done
# Active-rule migration MUST refuse a default installation, atomically.
if docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$activation" > /tmp/monitoria-aviso-activation-refusal.log 2>&1; then
 echo 'ERROR: activation accepted without approval' >&2;exit 1
fi
grep -q 'aviso_activation_requires_operational_approval' /tmp/monitoria-aviso-activation-refusal.log
{ printf "SET monitoria.aviso_activation_approved='true';\n";cat "$activation"; } | docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction
python3 "$here/backend_regressions.py"
echo 'Backend full migration rollback/repeat; operational activation refusal: PASS'
python3 "$here/gateway_regressions.py"
# Repeat the integrated backend with populated request/proof/history rows.
docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$backend"
python3 "$here/commercial_compatibility.py"
echo 'Integrated gateway: request identity, POST once, proof+ledger CAS, late ACK and commercial regressions PASS'
# Additive self-recipient consent is OFF, with no messages, wallet or cron.
recipient="$root/supabase/migrations/20261017011500_avisos_self_rule_recipient_optin_off.sql"
for repeat in 1 2; do
 docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$recipient"
done
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regprocedure('public.aviso_set_self_rule_recipient(uuid,uuid,boolean)') is not null")" = t ]
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regclass('private.aviso_rule_recipient_audit') is not null")" = t ]
echo 'Recipient consent additive migration, repeated installation and secure RPC: PASS'
pilot="$root/supabase/migrations/20261017020000_avisos_production_pilot_dispatch_guard_off.sql"
for repeat in 1 2; do
 docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$pilot"
done
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regclass('private.aviso_pilot_allowlist') is not null")" = t ]
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regprocedure('public.aviso_pilot_worker_state()') is not null")" = t ]
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select count(*) from private.aviso_pilot_allowlist where enabled=true")" = 0 ]
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select count(*) from pg_trigger where tgname in ('aviso_pilot_dispatch_guard','aviso_pilot_rule_gate') and not tgisinternal")" = 2 ]
echo 'Pilot scoped dispatch, authenticated gates, zero enabled tenants and repeated migration: PASS'

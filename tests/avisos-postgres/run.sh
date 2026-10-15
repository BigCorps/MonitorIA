#!/usr/bin/env bash
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
here="$root/tests/avisos-postgres"
container=monitoria-pr33-reaudit-pg17
if docker container inspect "$container" >/dev/null 2>&1; then echo 'Refusing to overwrite existing container' >&2; exit 1; fi
trap 'docker rm -f "$container" >/dev/null' EXIT
docker run -d --name "$container" --network none -e POSTGRES_HOST_AUTH_METHOD=trust postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24 >/dev/null
for attempt in $(seq 1 60); do docker exec "$container" pg_isready -U postgres >/dev/null 2>&1 && break; sleep .5; done
docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 < "$here/bootstrap.sql"
# Execute the COMPLETE file inside a transaction and roll it back first.
{ printf 'BEGIN;\n'; cat "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql"; printf '\nROLLBACK;\n'; } | docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1
[ "$(docker exec "$container" psql -X -qAt -U postgres -c "select to_regclass('public.aviso_rules') is null")" = t ]
for repeat in 1 2; do
 docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql"
done
python3 "$here/regressions.py"

# Repeat once more with populated history: no data or identity loss.
before="$(docker exec "$container" psql -X -qAt -U postgres -c "select md5(coalesce(string_agg(row_to_json(d)::text, chr(10) order by id), '')) from public.aviso_dispatches d")"
docker exec -i "$container" psql -X -q -U postgres -v ON_ERROR_STOP=1 --single-transaction < "$root/supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql"
after="$(docker exec "$container" psql -X -qAt -U postgres -c "select md5(coalesce(string_agg(row_to_json(d)::text, chr(10) order by id), '')) from public.aviso_dispatches d")"
[ "$before" = "$after" ]
echo 'Complete migration rollback, repeat and populated history integrity: PASS'

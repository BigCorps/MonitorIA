#!/usr/bin/env bash
set -euo pipefail
prefix="monitoria-rc7-gate2-$$"
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
if [[ $# -gt 1 ]]; then
  printf 'Uso: bash %s [diretório-de-evidências]\n' "${0##*/}" >&2
  exit 2
fi
tools_dir=$(mktemp -d)
trap 'docker rm -fv "$prefix-rest" "$prefix-db" >/dev/null 2>&1 || true
      docker network rm "$prefix" >/dev/null 2>&1 || true
      rm -rf "$tools_dir"' EXIT
npm install --prefix "$tools_dir" --no-audit --no-fund --loglevel error pg@8.16.3 >/dev/null
docker network create "$prefix" >/dev/null
password=$(openssl rand -hex 20)
secret=$(openssl rand -hex 32)
docker run -d --name "$prefix-db" --network "$prefix" --network-alias db -p 127.0.0.1::5432 \
  --tmpfs /var/lib/postgresql/data:rw,size=160m \
  -e "POSTGRES_PASSWORD=$password" postgres:17.6-alpine >/dev/null
for i in {1..40}; do
  if docker exec "$prefix-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 0.5
done
docker exec -i "$prefix-db" psql -U postgres -v ON_ERROR_STOP=1 >/dev/null <<SQL
create role authenticator with login noinherit password '$password';
create role initial_anonymous;
grant initial_anonymous to authenticator;
SQL
docker run -d --name "$prefix-rest" --network "$prefix" -p 127.0.0.1::3000 \
  -e "PGRST_DB_URI=postgres://authenticator:$password@db:5432/postgres" -e "PGRST_JWT_SECRET=$secret" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=initial_anonymous postgrest/postgrest:v13.0.8 >/dev/null
db=$(docker port "$prefix-db" 5432/tcp)
rest=$(docker port "$prefix-rest" 3000/tcp)
token=$(LAB_JWT_SECRET="$secret" node --input-type=module -e '
import { createHmac } from "node:crypto"
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")
const jwt = encode({ alg: "HS256", typ: "JWT" }) + "." + encode({ role: "service_role", exp: Math.floor(Date.now()/1000) + 900 })
process.stdout.write(jwt + "." + createHmac("sha256", process.env.LAB_JWT_SECRET).update(jwt).digest("base64url"))
')
command=(node --import tsx --test test/vip-mosaic-setup-transport.test.ts)
if [[ -n ${MONITORIA_VIP_GATE5_CAMERAS:-} ]]; then
  command=(node --import tsx tools/vip-mosaic-simulator/validate-flow.ts "$MONITORIA_VIP_GATE5_CAMERAS")
fi
MONITORIA_VIP_GATE2_POSTGRES="postgres://postgres:$password@$db/postgres" \
MONITORIA_VIP_GATE2_POSTGREST="http://$rest" \
MONITORIA_VIP_GATE2_POSTGREST_SERVICE_KEY="$token" \
MONITORIA_VIP_GATE2_PG_MODULE="$tools_dir/node_modules/pg" \
MONITORIA_VIP_GATE2_EVIDENCE="${1:-}" \
  "${command[@]}"

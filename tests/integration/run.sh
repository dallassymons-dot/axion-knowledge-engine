#!/usr/bin/env bash
set -euo pipefail

dashboard=${1:?Pass a local dashboard checkout}
revision=${2:-HEAD}
here=$(cd "$(dirname "$0")" && pwd)
temporary=$(mktemp -d)
name=axion-k2-$$
export AXION_FIXTURE_DB=$name-db
export AXION_FIXTURE_CONFIG=$temporary/config.json
export AXION_FIXTURE_ENGINE=${AXION_FIXTURE_ENGINE_SOURCE:-$(cd "$here/../.." && pwd)}
export AXION_FIXTURE_DASHBOARD=$temporary/dashboard
declare -a workers=()
cleanup() {
  if (("${#workers[@]}")); then kill "${workers[@]}" 2>/dev/null || true; fi
  docker stop "$name-rest" "$name-auth" "$name-db" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
  rm -rf "$temporary"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
on_error() {
  for log in "$temporary"/*.log; do
    if [[ -f "$log" ]]; then tail -25 "$log"; fi
  done
}
trap on_error ERR

mkdir "$AXION_FIXTURE_DASHBOARD"
git -C "$dashboard" archive "$revision" | tar -x -C "$AXION_FIXTURE_DASHBOARD"
if [[ "${AXION_REPLAY_ONLY:-false}" != true ]]; then
  (cd "$AXION_FIXTURE_DASHBOARD" &&
    npm ci --no-fund --no-audit --cache "${AXION_NPM_CACHE:-$temporary/npm-cache}" &&
    node --test tests/knowledge-contract.test.mjs $(for file in tests/{knowledge-broker-d71,business-integrations,document-transport-d72,ai-assistants,commercial-d9}.test.mjs; do [[ ! -f "$file" ]] || printf '%s\n' "$file"; done)
  ) >"$temporary/npm.log" 2>&1
  printf 'PASS Dashboard contract tests\n'
fi

docker network create "$name" >/dev/null
docker run -d --rm --name "$name-db" --network "$name" -e POSTGRES_HOST_AUTH_METHOD=trust pgvector/pgvector:pg17 >/dev/null
for i in {1..45}; do
  if docker exec "$name-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$name-db" createdb -U postgres axion_http_test
sql() {
  docker exec -i -e 'PGOPTIONS=-c search_path=public,extensions' "$name-db" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d axion_http_test "$@"
}
sql < "$here/bootstrap.sql"
sql <<'SQL'
drop table auth.users;
alter database axion_http_test set search_path to auth,public;
create function storage.operation() returns text language sql stable as $$
  select current_setting('storage.operation',true)
$$;
create schema vault;
create table vault.secrets(id uuid primary key default gen_random_uuid(), secret text not null);
create view vault.decrypted_secrets as select id, secret decrypted_secret from vault.secrets;
create function vault.create_secret(value text) returns uuid language sql as $$ insert into vault.secrets(secret) values(value) returning id $$;
create function vault.update_secret(target uuid, value text) returns void language sql as $$ update vault.secrets set secret=value where id=target $$;
SQL
fixture_key=axion-disposable-integration-signing-key-only
docker run -d --rm --name "$name-auth" --network "$name" -p 127.0.0.1:49912:9999 \
  -e API_EXTERNAL_URL=http://localhost:49912 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 \
  -e GOTRUE_DB_DRIVER=postgres -e "GOTRUE_DB_DATABASE_URL=postgres://postgres@$name-db:5432/axion_http_test?sslmode=disable" \
  -e GOTRUE_SITE_URL=http://localhost:3200 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
  -e "GOTRUE_JWT_SECRET=$fixture_key" -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
  -e GOTRUE_JWT_AUD=authenticated supabase/gotrue:v2.185.0 >/dev/null
ready() {
  for i in {1..45}; do
    if curl -fsS --max-time 2 "$1" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  return 1
}
ready http://127.0.0.1:49912/health
for migration in "$AXION_FIXTURE_DASHBOARD"/supabase/migrations/*.sql; do sql < "$migration"; done
for filename in platform_security.sql tech_desk_broker.sql self_service.sql business_integrations.sql tech_desk_reliability.sql knowledge_broker_d71.sql document_transport_d72.sql ai_assistants_d8.sql production_readiness_d9.sql storage_admission_d10.sql; do
  check="$AXION_FIXTURE_DASHBOARD/supabase/tests/$filename"
  if [[ -f "$check" ]]; then sql < "$check" >/dev/null; printf 'PASS %s\n' "$filename"; fi
done
replay() {
  node "$AXION_FIXTURE_ENGINE/eval/d71-replay.mjs" \
    "$AXION_FIXTURE_DASHBOARD/supabase/tests/knowledge_broker_d71_replay.mjs" "$AXION_FIXTURE_ENGINE/eval/$1.ts" |
    sql -At > "$temporary/replay.log"
  sed -n '/^{"case":/p' "$temporary/replay.log" > "$2"
  test -s "$2"
}
if [[ -n "${AXION_REPLAY_OUT:-}" ]]; then replay benchmark "$AXION_REPLAY_OUT"; fi
if [[ -n "${AXION_GENERALISATION_OUT:-}" ]]; then replay generalisation "$AXION_GENERALISATION_OUT"; fi
sql_performance() {
  if [[ -n "${AXION_SQL_PERF_OUT:-}" ]]; then
    rm -rf "$temporary/dashboard/node_modules" "$temporary/dashboard/.next"
    sql -At < "$here/../../eval/k6/retrieval.sql" | sed -n '/^{.*"foreignPassages":/p' > "$temporary/k6-sql.log"
    test -s "$temporary/k6-sql.log"
    cp "$temporary/k6-sql.log" "$AXION_SQL_PERF_OUT"
  fi
}
if [[ "${AXION_REPLAY_ONLY:-false}" == true ]]; then sql_performance; exit; fi
docker run -d --rm --name "$name-rest" --network "$name" -p 127.0.0.1:49913:3000 \
  -e "PGRST_DB_URI=postgres://postgres@$name-db:5432/axion_http_test" -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$fixture_key" postgrest/postgrest:v14.8 >/dev/null
ready http://127.0.0.1:49913/
if [[ "${AXION_D72:-false}" == true ]]; then
  export NODE_EXTRA_CA_CERTS=$temporary/transfer.pem
  export AXION_FIXTURE_TLS_KEY=$temporary/transfer.key
  export AXION_FIXTURE_WORKBOOK=$temporary/transport.xlsx
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
    -addext subjectAltName=IP:127.0.0.1 -keyout "$AXION_FIXTURE_TLS_KEY" -out "$NODE_EXTRA_CA_CERTS" >"$temporary/tls.log" 2>&1
  python3 "$here/large-workbook.py" "$AXION_FIXTURE_ENGINE/tests/fixtures/distribution.xlsx" "$AXION_FIXTURE_WORKBOOK"
fi
node "$here/gateway.mjs" >"$temporary/gateway.log" 2>&1 & workers+=("$!")
ready http://127.0.0.1:49914/auth/v1/health
if [[ "${AXION_D72:-false}" == true ]]; then
  node "$here/transfer.mjs" >"$temporary/transfer.log" 2>&1 & workers+=("$!")
  for i in {1..20}; do
    if curl --cacert "$NODE_EXTRA_CA_CERTS" -fsS https://127.0.0.1:3210/health >/dev/null 2>&1; then break; fi
    sleep 1
  done
  curl --cacert "$NODE_EXTRA_CA_CERTS" -fsS https://127.0.0.1:3210/health >/dev/null
fi
node "$here/start.mjs" hub >"$temporary/hub.log" 2>&1 & workers+=("$!")
node "$here/start.mjs" engine >"$temporary/engine.log" 2>&1 & workers+=("$!")
ready http://127.0.0.1:3201/healthz
ready http://127.0.0.1:3200/
if [[ -n "${AXION_REFERENCE_ENGINE_SOURCE:-}" ]]; then
  AXION_FIXTURE_ENGINE="$AXION_REFERENCE_ENGINE_SOURCE" AXION_FIXTURE_ENGINE_PORT=3203 node "$here/start.mjs" engine >"$temporary/reference.log" 2>&1 & workers+=("$!")
  ready http://127.0.0.1:3203/healthz
  AXION_FIXTURE_ENGINE_PORT=3203 AXION_HTTP_PERF_OUT="${AXION_REFERENCE_PERF_OUT:-}" node "$here/workflow.mjs"
fi
node "$here/workflow.mjs"
if [[ "${AXION_D71:-false}" == true ]]; then
  AXION_D71=false AXION_D72=false AXION_FIXTURE_ENGINE_PORT=3202 node "$here/start.mjs" engine >"$temporary/legacy.log" 2>&1 & workers+=("$!")
  ready http://127.0.0.1:3202/healthz
  AXION_D71=false AXION_D72=false AXION_FIXTURE_ENGINE_PORT=3202 node "$here/workflow.mjs"
  printf 'PASS legacy engine admission against D7.1\n'
fi

sql_performance

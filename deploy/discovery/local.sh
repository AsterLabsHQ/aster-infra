#!/usr/bin/env bash
# Convenience wrapper for a separate Compose project. Never read the default .env.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
dir=.ones-discovery-local
env_file="$dir/discovery.env"
compose=(docker compose -p aster-discovery --env-file "$env_file" -f compose.yaml -f compose.discovery.yaml --profile discovery)
if [[ ${1:-} != init ]]; then
  exec "${compose[@]}" "$@"
fi
bash deploy/discovery/prepare.sh "$dir"
source "$env_file"
"${compose[@]}" up -d --wait nacos postgres
bash deploy/discovery/bootstrap.sh "$env_file" "${compose[@]}" exec -T nacos
"${compose[@]}" run --rm --build --no-deps migration migrate
"${compose[@]}" run --rm --no-deps migration create-tenant local 'Local workspace' \
  --owner-login local-admin --owner-name 'Local owner' > "$dir/owner.txt"
printf "CREATE ROLE aster_runtime LOGIN PASSWORD '%s';\n" "$ASTER_RUNTIME_PASSWORD" |
  "${compose[@]}" exec -T postgres psql -X -U ones -v ON_ERROR_STOP=1
"${compose[@]}" exec -T postgres psql -X -U ones -v app_schema=public -v runtime_role=aster_runtime \
  < deploy/postgres/provision-runtime.sql
"${compose[@]}" up -d --build --wait --wait-timeout 120
echo "Local owner setup link saved to $dir/owner.txt"

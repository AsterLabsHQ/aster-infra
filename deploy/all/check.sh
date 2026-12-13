#!/usr/bin/env bash
# The compatibility entry point needs the matching service checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash ../aster-server/deploy/all/check.sh

model() {
  docker compose "$@" config --format json | jq -ceS '{name,services,networks,volumes}'
}
for profile in "" media; do
  args=()
  if [[ -n $profile ]]; then args=(--profile "$profile"); fi
  expected=$(cd ../aster-server && model "${args[@]}")
  actual=$(model -f compose.all.yaml "${args[@]}")
  [[ $actual == "$expected" ]] || { echo "Full stack differs from aster-server" >&2; exit 1; }
done
echo "Compatibility entry point matches the standalone stack"

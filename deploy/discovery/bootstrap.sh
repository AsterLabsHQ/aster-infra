#!/usr/bin/env bash
# Initialize a NEW standalone registry using curl inside its private network.
# Usage: bootstrap.sh ENV_FILE docker compose ... exec -T nacos
set -euo pipefail
source "$1"
shift
runner=("$@")
base=http://127.0.0.1:8848/nacos/v1
post() {
  # Keep credentials out of URLs, command-line arguments and console output.
  printf '%s' "$2" | "${runner[@]}" curl -fsS --max-time 10 --data-binary @- "$base/$1"
}
post auth/users/admin "password=$ASTER_REGISTRY_ADMIN_PASSWORD" >/dev/null
token=$(post auth/login "username=nacos&password=$ASTER_REGISTRY_ADMIN_PASSWORD" | jq -er .accessToken)
post console/namespaces "accessToken=$token&customNamespaceId=$ONES_DISCOVERY_NAMESPACE&namespaceName=$ONES_DISCOVERY_NAMESPACE" | grep -qx true
post auth/users "accessToken=$token&username=$ONES_DISCOVERY_USERNAME&password=$ONES_DISCOVERY_PASSWORD" | jq -e '.code==200' >/dev/null
post auth/roles "accessToken=$token&role=ASTER&username=$ONES_DISCOVERY_USERNAME" | jq -e '.code==200' >/dev/null
post auth/permissions "accessToken=$token&role=ASTER&resource=$ONES_DISCOVERY_NAMESPACE:*:*&action=rw" | jq -e '.code==200' >/dev/null

#!/usr/bin/env bash
# Offline topology checks. Never print rendered credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for script in deploy/discovery/*.sh scripts/acceptance/discovery.sh; do bash -n "$script"; done
bash deploy/discovery/prepare.sh "$tmp/keys"
docker compose --env-file "$tmp/keys/discovery.env" -f compose.yaml -f compose.discovery.yaml \
  --profile discovery --profile bootstrap config --format json |
  jq -e '
    .networks.services.internal and
    (.networks.services.ipam.config[0].ip_range | endswith(".128/25")) and
    (.services["business-gateway"].networks.services.ipv4_address | endswith(".10")) and
    (.services["openapi-gateway"].networks.services.ipv4_address | endswith(".11")) and
    (.services.nacos.networks.services.ipv4_address | endswith(".2")) and
    (.services.nacos.environment.NACOS_AUTH_ENABLE=="true") and
    (.services.nacos.expose | sort == ["8848","9848"]) and
    (.services | to_entries | all(
      if .key=="business-gateway" or .key=="openapi-gateway" then
        (.value.ports | length==1 and all(.host_ip=="127.0.0.1")) and
        (.value.environment | has("ONES_DATABASE_URL") or has("ONES_RPC_KEY") | not)
      else (.value.ports // [] | length==0) end
    )) and
    (.services | to_entries | map(select(.value.environment.ONES_DISCOVERY_MODE=="dynamic")) |
      length==7 and all(.value.environment.ONES_DISCOVERY_ADDR=="nacos:8848" and .value.build.args.ASTER_COMMAND==.key and (.value.healthcheck.test[-1] | endswith("/healthz"))))
  ' >/dev/null
echo "Discovery network, exposed ports and seven process configurations passed"

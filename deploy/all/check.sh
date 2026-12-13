#!/usr/bin/env bash
# Offline checks only. Do not create resources or render any generated keys.
set -euo pipefail
cd "$(dirname "$0")/../.."
for f in deploy/all/*.sh; do bash -n "$f"; done
compose=(docker compose -f compose.all.yaml)
"${compose[@]}" --profile media config --format json | jq -e '
  .services["media-jobs"] | .profiles == ["media"] and .command == ["run-media-jobs"] and
  (.volumes | any(.target=="/media" and .read_only and (.bind.create_host_path|not)))' >/dev/null
"${compose[@]}" config --format json | jq -e '
  .networks.services.internal and
  (.networks.services.ipam.config[0].ip_range == "172.28.145.128/25") and
  (.services | keys == ([
    "credentials","migrate","provision","tenant","kafka-init",
    "postgres","nacos","kafka","minio",
    "business-gateway","openapi-gateway","identity","project","workitem","planning","insights",
    "workflow-jobs","automation","deliver-events","file-jobs","relay-events","project-events"
  ] | sort)) and
  (.services | to_entries | all(
    if .key=="business-gateway" or .key=="openapi-gateway" or .key=="minio" then
      (.value.ports | length==1 and all(.host_ip=="127.0.0.1"))
    else (.value.ports // [] | length==0) end
  )) and
  (.services | to_entries | map(select(.value.environment.ONES_DISCOVERY_MODE=="dynamic")) |
    length==7 and all(.value.environment.ONES_DISCOVERY_ADDR=="nacos:8848" and
      (.value.environment|keys|all(test("^ONES_(IDENTITY|PROJECT|WORKITEM|PLANNING|INSIGHTS)_URL$")|not)) and
      .value.build.args.ASTER_COMMAND==.key and (.value.healthcheck.test[-1]|endswith("/healthz")) and
      (.value.volumes | all(.read_only)) and
      (if (.key|endswith("-gateway")) then (.value.volumes|map(.source)==["sdk"]) else
       (.value.volumes|any(.target=="/rpc")) end))) and
  (.services | [.["workflow-jobs"],.automation,.["deliver-events"],.["file-jobs"],.["relay-events"],.["project-events"]]
    | all(.depends_on.tenant.condition=="service_completed_successfully")
      and (map(.command[0])|sort)==(["run-workflow-jobs","run-automation","deliver-events","run-file-jobs","relay-events","project-events"]|sort)) and
  (.services | [.["relay-events"],.["project-events"]] | all(
    .depends_on["kafka-init"].condition=="service_completed_successfully" and
    .environment.ONES_KAFKA_TOPIC=="aster-events" and .environment.ONES_KAFKA_BROKERS=="kafka:19092")) and
  (.services | [.project,.workitem,.planning,.["file-jobs"]] | all(
    .environment.ONES_FILESTORE_S3_ENDPOINT=="http://minio:9000" and
    .environment.ONES_FILESTORE_S3_PUBLIC_ENDPOINT=="http://127.0.0.1:19000"))
' >/dev/null
echo "Full local stack and optional media profile validated"

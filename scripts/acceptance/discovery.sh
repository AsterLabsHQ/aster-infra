#!/usr/bin/env bash
# Linux, Bash, jq, openssl, Go, and a local Docker or rootless Podman engine.
# No published ports. Every resource, credential and fault belongs to this run.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
engine=${CONTAINER_ENGINE:-docker}
server=${SERVER_ROOT:-../aster-server}
tmp=$(mktemp -d)
run=aster-discovery-$(openssl rand -hex 6)
net=10.218.$((RANDOM%240+10))
pg=docker.io/library/postgres:17-alpine
registry=docker.io/nacos/nacos-server:v2.5.2
cleanup() {
  local id
  # Drain callers before removing the registry and database.
  local -a processes=()
  mapfile -t processes < <("$engine" ps -q --filter "label=aster.discovery.process=$run")
  if (( ${#processes[@]} )); then
    "$engine" stop -t 35 "${processes[@]}" >/dev/null || true
  fi
  for id in $("$engine" ps -aq --filter "label=aster.discovery.test=$run"); do
    "$engine" rm -fv "$id" >/dev/null || true
  done
  "$engine" network rm "$run" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
wait_for() {
  for attempt in {1..60}; do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  echo "Timeout in $1" >&2
  exit 1
}
start() {
  local name=$1 addr=$2
  shift 2
  "$engine" run -d --label "aster.discovery.test=$run" --name "$run-$name" \
    --network "$run" --ip "$net.$addr" "$@" >/dev/null
}
registry_exec() { "$engine" exec -i "$run-registry" "$@"; }
probe() { "$engine" exec -i "$run-probe" "$@"; }
ready() {
  registry_exec bash -ec 'curl -fsS http://localhost:8848/nacos/v1/console/health/readiness | grep -qx OK && true >/dev/tcp/127.0.0.1/9848'
}
db() { "$engine" exec -i "$run-db" psql -X -v ON_ERROR_STOP=1 -U ones "$@"; }
cli() {
  ONES_DATABASE_URL="postgres://ones:$ONES_POSTGRES_PASSWORD@$net.3:5432/ones?sslmode=disable" \
    "$engine" run --rm --network "$run" --label "aster.discovery.test=$run" \
    -v "$tmp/bin/server:/aster:ro" -e ONES_DATABASE_URL --entrypoint /aster "$pg" "$@"
}

mkdir "$tmp/bin"
roles=(identity project workitem planning insights business-gateway openapi-gateway)
commands=(./cmd/server)
for role in "${roles[@]}"; do commands+=("./cmd/$role"); done
CGO_ENABLED=0 GOOS=linux go -C "$server" build -mod=readonly -trimpath -ldflags='-s -w' -o "$tmp/bin/" "${commands[@]}"
chmod 0755 "$tmp"/bin/*
bash deploy/discovery/prepare.sh "$tmp/scope"
source "$tmp/scope/discovery.env"
network_args=()
if [[ ${engine##*/} == podman ]]; then network_args+=(--disable-dns); fi
"$engine" network create --internal --subnet "$net.0/24" "${network_args[@]}" "$run" >/dev/null
export NACOS_AUTH_TOKEN NACOS_AUTH_IDENTITY_KEY NACOS_AUTH_IDENTITY_VALUE
start registry 2 -e MODE=standalone -e NACOS_AUTH_ENABLE=true -e NACOS_AUTH_TOKEN \
  -e NACOS_AUTH_IDENTITY_KEY -e NACOS_AUTH_IDENTITY_VALUE -e JVM_XMS=256m -e JVM_XMX=512m -e JVM_XMN=128m "$registry"
export POSTGRES_PASSWORD=$ONES_POSTGRES_PASSWORD
start db 3 --tmpfs /var/lib/postgresql/data:rw,size=1g -e POSTGRES_USER=ones -e POSTGRES_PASSWORD "$pg"
wait_for "$engine" exec "$run-db" pg_isready -U ones
cli migrate
cli create-tenant acceptance 'Discovery acceptance' --owner-login tester --owner-name Tester >"$tmp/tenant"
printf "CREATE ROLE aster_runtime LOGIN PASSWORD '%s';\n" "$ASTER_RUNTIME_PASSWORD" | db
db -v app_schema=public -v runtime_role=aster_runtime < deploy/postgres/provision-runtime.sql
wait_for ready
bash deploy/discovery/bootstrap.sh "$tmp/scope/discovery.env" "$engine" exec -i "$run-registry"
"$engine" exec "$run-db" sh -ec "nc -w 3 -zv $net.2 8848 && nc -w 3 -zv $net.2 9848"
base=http://127.0.0.1:8848/nacos/v1
login() {
  printf 'username=%s&password=%s' "$1" "$2" |
    registry_exec curl -fsS --data-binary @- "$base/auth/login" | jq -er .accessToken
}
admin=$(login nacos "$ASTER_REGISTRY_ADMIN_PASSWORD")
app=$(login "$ONES_DISCOVERY_USERNAME" "$ONES_DISCOVERY_PASSWORD")
registry_call() {
  printf 'accessToken: %s\n' "$admin" | registry_exec curl -fsS -H @- "$@"
}
# The SDK account must have no access to another namespace.
foreign=$(printf 'accessToken: %s\n' "$app" | registry_exec curl -sS -H @- -o /dev/null -w '%{http_code}' \
  "$base/ns/instance/list?namespaceId=other&groupName=ASTER&serviceName=aster.identity.http")
[[ $foreign == 403 ]] || { echo "namespace isolation failed ($foreign)" >&2; exit 1; }
echo "Registry authenticated, foreign namespace denied, both SDK ports reachable"
export ONES_DISCOVERY_USERNAME ONES_DISCOVERY_PASSWORD ONES_DISCOVERY_NAMESPACE ONES_DISCOVERY_GROUP ONES_DISCOVERY_CLUSTER
export ONES_DATABASE_URL="postgres://aster_runtime:$ASTER_RUNTIME_PASSWORD@$net.3:5432/ones?sslmode=disable"
service() {
  local role=$1 ip=$2 port=$3 name=${4:-$1} prefix=${1^^} cert=resource
  local args=()
  if [[ $role == identity ]]; then
    cert=identity
    args+=(-e ONES_IDENTITY_GRPC_ADDR=0.0.0.0:9101)
  fi
  if [[ $role != *gateway ]]; then
    args+=(-e ONES_DATABASE_URL -e "ONES_AUTH_TRUSTED_PROXY_CIDRS=$net.20/32,$net.21/32"
      -e ONES_RPC_CA=/ca.pem -e ONES_RPC_CERT=/rpc.pem -e ONES_RPC_KEY=/rpc.key
      -v "$tmp/scope/ca.pem:/ca.pem:ro" -v "$tmp/scope/$cert.pem:/rpc.pem:ro" -v "$tmp/scope/$cert.key:/rpc.key:ro")
  fi
  start "$name" "$ip" --label "aster.discovery.process=$run" --user 10001:10001 --read-only --tmpfs /tmp --cap-drop ALL \
    -v "$tmp/bin/$role:/aster:ro" "${args[@]}" -e "ONES_${prefix//-/_}_ADDR=0.0.0.0:$port" \
    -e ONES_DISCOVERY_MODE=dynamic -e ONES_DISCOVERY_ADDR="$net.2:8848" -e ONES_DISCOVERY_NAMESPACE \
    -e ONES_DISCOVERY_GROUP -e ONES_DISCOVERY_CLUSTER -e ONES_DISCOVERY_USERNAME -e ONES_DISCOVERY_PASSWORD \
    -e ONES_IDENTITY_URL=invalid -e ONES_PLANNING_URL=invalid --entrypoint /aster "$pg"
}
instances() {
  registry_call "$base/ns/instance/list?namespaceId=$ONES_DISCOVERY_NAMESPACE&groupName=ASTER&serviceName=aster.$1" |
    jq -e --argjson count "$2" --arg kind "${1##*.}" --arg prefix "$net." \
      '[.hosts[] | select(.enabled and .healthy and .weight>0 and .metadata.kind==$kind and (.ip|startswith($prefix))) | .metadata.id] | unique | length == $count'
}
enable() {
  registry_call -X PUT -d "namespaceId=$ONES_DISCOVERY_NAMESPACE&groupName=ASTER&serviceName=aster.$1&ip=$net.$2&port=$3&enabled=$4&ephemeral=true&clusterName=DEFAULT" "$base/ns/instance" | grep -qx ok
}
# Keep the HTTP probe alive even during a registry outage.
start probe 4 --entrypoint sh "$registry" -c 'trap "exit 0" TERM; sleep 600 & wait'
business=http://$net.20:8080
open=http://$net.21:8081
check() {
  local expected=$1 url=$2 code
  shift 2
  code=$(probe curl -sS --max-time 5 -H 'Host: localhost' -o /dev/null -w '%{http_code}' "$@" "$url") || return 1
  [[ $code == "$expected" ]] || { echo "$url returned $code, expected $expected" >&2; return 1; }
}
service business-gateway 20 8080
service openapi-gateway 21 8081
wait_for check 502 "$business/healthz"
service identity 11 8101
service project 12 8102
service workitem 13 8103
service planning 14 8104
service insights 15 8105
for svc in identity project workitem planning insights; do wait_for instances "$svc.http" 1; done
wait_for instances identity.grpcs 1
wait_for check 200 "$business/healthz"
wait_for check 404 "$open/open/v1/auth/session"
check 404 "$business/oauth/token" -X POST
check 401 "$open/oauth/token" -d grant_type=client_credentials
# A temporary HTTP registration without heartbeats becomes unhealthy while
# its process is still reachable. Only send anonymous health probes here.
probe_query="namespaceId=$ONES_DISCOVERY_NAMESPACE&groupName=ASTER&serviceName=aster.identity.http&ip=$net.12&port=8102&ephemeral=true&clusterName=DEFAULT"
registry_call -X POST -d "$probe_query&healthy=true&enabled=true" \
  --data-urlencode 'metadata={"kind":"http","id":"probe"}' "$base/ns/instance" | grep -qx ok
wait_for instances identity.http 2
enable identity.http 11 8101 false
wait_for instances identity.http 1
wait_for check 200 "$business/healthz"
unhealthy() {
  registry_call "$base/ns/instance/list?namespaceId=$ONES_DISCOVERY_NAMESPACE&groupName=ASTER&serviceName=aster.identity.http&healthyOnly=false" |
    jq -e 'any(.hosts[]; .metadata.id=="probe" and .enabled and .healthy==false)' >/dev/null &&
    check 502 "$business/healthz"
}
wait_for unhealthy
check 200 "http://$net.12:8102/healthz"
registry_call -X DELETE "$base/ns/instance?$probe_query" | grep -qx ok
enable identity.http 11 8101 true
wait_for check 200 "$business/healthz"
echo "Unhealthy but reachable endpoint filtered before removal"

# Issue and revoke a real member token via the business gateway.
setup=$(sed -n 's/.*#password-setup=//p' "$tmp/tenant")
printf '{"token":"%s","password":"%s"}' "$setup" "$(openssl rand -hex 24)" |
  probe curl -fsSi -H 'Host: localhost' -H 'Content-Type: application/json' --data-binary @- \
    "$business/open/v1/auth/password-setup:complete" >"$tmp/login"
cookie=$(sed -n 's/^Set-Cookie: \([^;]*\);.*/\1/p' "$tmp/login")
session=$(probe curl -fsS -H 'Host: localhost' -H "Cookie: $cookie" "$business/open/v1/auth/session")
csrf=$(jq -er .csrfToken <<<"$session")
tokens=$business/open/v1/tenant/members/$(jq -er .memberId <<<"$session")/access-tokens
issued=$(probe curl -fsS -H 'Host: localhost' -H "Cookie: $cookie" -H "X-CSRF-Token: $csrf" \
  -H 'Content-Type: application/json' -d '{"name":"discovery"}' "$tokens")
bearer="Authorization: Bearer $(jq -er .token <<<"$issued")"
read_api() { check "$1" "$business/open/v1/${2:-holiday-calendars}" -H "$bearer"; }
paths=(projects my-work holiday-calendars me/recent-items)
for path in "${paths[@]}"; do wait_for read_api 200 "$path"; done
check 401 "$open/open/v1/projects" -H "$bearer" -H "Cookie: $cookie"
check 401 "$business/open/v1/projects" -H 'Authorization: Bearer ones_app_rejected'
echo "Both gateway policies and all four authenticated service calls passed"
# Exercise an installation credential through both the identity RPC and
# project grant check. Only the open gateway may accept this bearer.
create() {
  probe curl -fsS -H 'Host: localhost' -H "$bearer" -H 'Content-Type: application/json' \
    -d "$2" "$business/open/v1/$1"
}
space=$(create spaces '{"name":"Discovery"}' | jq -er .id)
input=$(jq -cn --arg space "$space" '{name:"Discovery",templateId:"software",spaceId:$space}')
hash=$(create projects:preview "$input" | jq -er .previewHash)
project=$(create projects "$(jq -c --arg hash "$hash" '.previewHash=$hash' <<<"$input")" | jq -er .id)
application=$(create applications '{"name":"Discovery","visibility":"private","scopes":["projects:read"]}' | jq -er .id)
install=$(create application-installations "$(jq -cn --arg app "$application" '{applicationId:$app,scopes:["projects:read"]}')")
installation=$business/open/v1/application-installations/$(jq -er .installation.id <<<"$install")
check 200 "$installation/projects/$project" -X PUT -H "$bearer" -H 'Content-Type: application/json' -d '{"role":"viewer"}'
basic=$(jq -er '(.clientId+":"+.clientSecret)|@base64' <<<"$install")
oauth=$(printf 'Authorization: Basic %s\n' "$basic" | probe curl -fsS -H 'Host: localhost' -H @- \
  -d 'grant_type=client_credentials&scope=projects:read' "$open/oauth/token" | jq -er .access_token)
access="Authorization: Bearer $oauth"
probe curl -fsS -H 'Host: localhost' -H "$access" "$open/open/v1/projects" |
  jq -e --arg id "$project" 'any(.items[]; .id==$id)' >/dev/null
check 401 "$business/open/v1/projects" -H "$access"
check 204 "$installation" -X DELETE -H "$bearer"
check 401 "$open/open/v1/projects" -H "$access" -H "Cookie: $cookie"
echo "OAuth exchange, project grant, gateway isolation and installation revocation passed"
service planning 16 8104 second
wait_for instances planning.http 2
hits() { "$engine" logs "$run-$1" 2>&1 | jq -s '[.[] | select(.route=="/open/v1/holiday-calendars" and .status==200)]|length'; }
seen_second() { read_api 200 && (( $(hits second) > 0 )); }
wait_for seen_second
before=$(hits planning)
other=$(hits second)
for i in {1..8}; do read_api 200; done
a=$(( $(hits planning)-before ))
b=$(( $(hits second)-other ))
echo "Planning replicas served $a and $b of eight requests"
[[ $a == 4 && $b == 4 ]]
enable planning.http 14 8104 false
wait_for instances planning.http 1
sleep 1
before=$(hits planning)
for i in {1..4}; do read_api 200; done
[[ $(hits planning) == "$before" ]]
enable planning.http 14 8104 true
wait_for instances planning.http 2
enable identity.grpcs 11 9101 false
wait_for read_api 502 projects
read_api 200 me
enable identity.grpcs 11 9101 true
wait_for read_api 200 projects
echo "Disabled instances drained, identity HTTP stayed healthy during RPC outage"
"$engine" stop -t 35 "$run-second" >/dev/null
wait_for instances planning.http 1
wait_for read_api 200
kind() {
  registry_call -X PUT -d "namespaceId=$ONES_DISCOVERY_NAMESPACE&groupName=ASTER&serviceName=aster.planning.http&ip=$net.14&port=8104&ephemeral=true&clusterName=DEFAULT" \
    --data-urlencode "metadata={\"kind\":\"$1\"}" "$base/ns/instance" | grep -qx ok
}
kind grpcs
wait_for instances planning.http 0
wait_for read_api 502
kind http
wait_for instances planning.http 1
wait_for read_api 200
echo "Gateway rejected a healthy endpoint with mismatched protocol metadata"
"$engine" kill "$run-planning" >/dev/null
wait_for instances planning.http 0
wait_for read_api 502
"$engine" start "$run-planning" "$run-second" >/dev/null
wait_for instances planning.http 2
wait_for read_api 200
"$engine" restart -t 15 "$run-registry" >/dev/null
wait_for ready
admin=$(login nacos "$ASTER_REGISTRY_ADMIN_PASSWORD")
wait_for instances identity.grpcs 1
wait_for instances planning.http 2
# Each process reconnects independently. Verify all subscriptions have
# recovered before asserting immediate revocation on the next request.
for path in "${paths[@]}"; do wait_for read_api 200 "$path"; done
echo "Graceful exit, abrupt loss to zero, recovery and registry restart passed"
check 204 "$tokens/$(jq -er .id <<<"$issued")" -X DELETE -H "Cookie: $cookie" -H "X-CSRF-Token: $csrf"
for path in "${paths[@]}"; do read_api 401 "$path"; done
echo "Revocation enforced immediately in every resource service"

# Stop callers and providers with the registry offline. Discovery cleanup
# must not multiply per-subscription timeouts by the number of backends.
"$engine" stop -t 20 "$run-registry" >/dev/null
wait_for check 502 "$business/healthz"
for role in openapi-gateway project identity; do
  started=$SECONDS
  "$engine" stop -t 15 "$run-$role" >/dev/null
  status=$("$engine" inspect -f '{{.State.ExitCode}}' "$run-$role")
  echo "$role stopped in $((SECONDS-started))s with exit code $status"
  [[ $status == 0 ]]
done
"$engine" start "$run-registry" >/dev/null
wait_for ready
"$engine" start "$run-identity" "$run-project" >/dev/null
wait_for check 200 "$business/healthz"
wait_for read_api 401 projects
echo "Unavailable registry cleared routes, clean process exits and reconnection passed"

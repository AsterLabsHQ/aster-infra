#!/usr/bin/env bash
# Disposable Ubuntu 24.04 VM only. Run from the repo root.
set -euo pipefail
cd media
test -z "$(gofmt -l .)"
go vet ./...
go test -race -count=1 ./...
tmp=$(mktemp -d)
trap 'sudo journalctl -u aster-media.service --no-pager --lines=150; sudo systemctl stop aster-media.service || true; rm -rf -- "$tmp"' EXIT
go build -trimpath -o "$tmp/launcher" .
sudo apt-get -qq update
sudo apt-get install -y --no-install-recommends skopeo umoci python3 ffmpeg ca-certificates util-linux
digest=$(sudo bash test/rootfs.sh)
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
rootfs=/var/lib/aster-media/images/$digest/rootfs
# Exercise both paths even if the shim fails. Both are required.
shim=0
sudo bash test/containerd.sh "$rootfs" || shim=$?

# A private coordinator CA, one authorized client, and a sibling SAN that must fail.
cd "$tmp"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
  -subj /CN=ci -out coordinator-ca.crt -keyout ca.key
for name in server coordinator sibling; do
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN="$name" \
    -keyout "$name.key" -out "$name.csr"
  if [[ $name == server ]]; then
    printf 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' >ext
  else
    printf 'subjectAltName=DNS:%s.media.internal\nextendedKeyUsage=clientAuth\n' "$name" >ext
  fi
  openssl x509 -req -in "$name.csr" -CA coordinator-ca.crt -CAkey ca.key \
    -CAcreateserial -out "$name.crt" -days 1 -extfile ext
done
cd - >/dev/null
jq --arg d "$digest" '.Recipes = (["isolation","hold","unsafe","overspend","image","malformed"] |
  map({key:.,value:$d}) | from_entries) | .InputMiB=2 | .OutputMiB=1 | .TimeoutSeconds=75' \
  launcher.example.json > "$tmp/launcher.json"
sudo install -d -m 0700 /etc/aster-media
sudo install -m 0600 "$tmp"/{server.key,server.crt,coordinator-ca.crt,launcher.json} /etc/aster-media/
sudo install -m 0755 "$tmp/launcher" /usr/local/sbin/aster-media-launcher
sudo install -m 0644 aster-media.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start aster-media.service
python3 test/acceptance.py "$tmp"
if ((shim != 0)); then
  echo "::error::containerd + runsc verification failed"
  exit "$shim"
fi

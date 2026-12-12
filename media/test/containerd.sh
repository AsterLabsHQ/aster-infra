#!/usr/bin/env bash
# Smoke-test the shim directly, with a local rootfs and a private containerd.
# https://gvisor.dev/docs/user_guide/containerd/quick_start/#ctr
set -euo pipefail

rootfs=$(realpath -e -- "${1:?expected a rootfs directory}")
[[ $EUID == 0 && $rootfs != / && -x $rootfs/bin/sh ]]
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
tmp=$(mktemp -d /tmp/media.XXXXXXXX)
socket=$tmp/containerd.sock
id=probe-${tmp##*.}
daemon=
ctr=("$tmp/bin/ctr" --address "$socket" --namespace "$id")

cleanup() {
  local status=$?
  if [[ -n $daemon ]]; then
    if ((status != 0)); then
      cat "$tmp/daemon.log" >&2
      timeout 5 "${ctr[@]}" tasks delete --force "$id" || true
      timeout 5 "${ctr[@]}" containers delete "$id" || true
    fi
    kill "$daemon" 2>/dev/null || true
    wait "$daemon" || true
  fi
  rm -rf -- "$tmp"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Extract only ctr and the daemon. Ignore the runner's system installation.
cd "$tmp"
version=2.4.3
sha256=6dd3ba14eaf09019fc38e75a37943f1465d042044587919e3423214775c46f3c
curl --proto '=https' -fsSL --retry 3 --max-time 180 \
  "https://github.com/containerd/containerd/releases/download/v$version/containerd-$version-linux-amd64.tar.gz" \
  -o containerd.tar.gz
printf '%s  containerd.tar.gz\n' "$sha256" | sha256sum --check --strict
tar -xzf containerd.tar.gz bin/containerd bin/ctr

cat >daemon.toml <<EOF
version = 4
root = "$tmp/root"
state = "$tmp/state"
disabled_plugins = ["io.containerd.grpc.v1.cri", "io.containerd.cri.v1.runtime", "io.containerd.cri.v1.images", "io.containerd.nri.v1.nri"]
[plugins."io.containerd.server.v1.grpc"]
  address = "$socket"
[plugins."io.containerd.server.v1.ttrpc"]
  address = "$socket.ttrpc"
EOF
cat >shim.toml <<EOF
binary_name = "/usr/local/bin/runsc"
root = "$tmp/runsc"
[runsc_config]
  network = "none"
  platform = "systrap"
EOF

"$tmp/bin/containerd" --config "$tmp/daemon.toml" >daemon.log 2>&1 &
daemon=$!
for _ in {1..100}; do
  kill -0 "$daemon"
  [[ -S $socket ]] && break
  sleep 0.1
done
timeout 10 "${ctr[@]}" version
timeout --kill-after=5 60 "${ctr[@]}" run --rm --runtime io.containerd.runsc.v1 \
  --runtime-config-path "$tmp/shim.toml" --read-only --rootfs "$rootfs" "$id" \
  /bin/sh -ec 'PATH=/usr/bin:/bin:/usr/sbin:/sbin; exec dmesg' >guest.log
grep -F 'Starting gVisor...' guest.log

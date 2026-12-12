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
      echo "containerd probe failed (status $status)" >&2
      if [[ -f $tmp/result/guest.log ]]; then
        cat "$tmp/result/guest.log" >&2
      else
        echo "No guest.log produced" >&2
      fi
      tail -n 30 "$tmp/daemon.log" >&2
      timeout 5 "${ctr[@]}" tasks delete --force "$id" 2>/dev/null || true
      timeout 5 "${ctr[@]}" containers delete "$id" 2>/dev/null || true
    fi
    kill "$daemon" 2>/dev/null || true
    wait "$daemon" || true
  fi
  # runsc caches a namespace bind mount even after the final sandbox exits.
  local netns="$tmp/runsc/$id/null-netns"
  if mountpoint -q "$netns"; then
    umount -- "$netns"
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
  directfs = "false"
  overlay2 = "none"
EOF

"$tmp/bin/containerd" --config "$tmp/daemon.toml" >daemon.log 2>&1 &
daemon=$!
for _ in {1..100}; do
  kill -0 "$daemon"
  [[ -S $socket ]] && break
  sleep 0.1
done
timeout 10 "${ctr[@]}" version
# A short-lived init can exit before the shim forwards stdout. Write the
# kernel's boot log to a fresh bind mount and force the syslog syscall.
mkdir result
timeout --kill-after=5 60 "${ctr[@]}" run --rm --null-io --runtime io.containerd.runsc.v1 \
  --mount "type=bind,src=$tmp/result,dst=/output,options=bind:rw:nosuid:nodev:noexec" \
  --runtime-config-path "$tmp/shim.toml" --read-only --rootfs "$rootfs" "$id" \
  /bin/sh -ec '
    exec >/output/guest.log 2>&1
    /usr/bin/uname -a
    exec /usr/bin/dmesg --syslog
  '
grep -Fq 'Starting gVisor...' result/guest.log
cat result/guest.log

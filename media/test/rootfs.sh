#!/usr/bin/env bash
# Disposable Ubuntu runner only. No registry, daemon, or test-only launcher mode.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
[[ $EUID == 0 ]] || { echo "run as root on the CI runner" >&2; exit 2; }
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=media/prepare-rootfs.sh
source "$here/../prepare-rootfs.sh"
work=$(mktemp -d /tmp/aster-media-fixture.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT

expect_refused() {
    if bash -euc 'source "$1"; install_rootfs "$2" "$3"' _ \
        "$here/../prepare-rootfs.sh" "oci:$work/unsafe:media" "$1" >"$work/refusal" 2>&1 ||
        ! grep -Fq "$2" "$work/refusal" || [[ -e /var/lib/aster-media/images/$1 ]]; then
        cat "$work/refusal" >&2
        echo "unexpected outcome for $2" >&2
        exit 1
    fi
}

{
    umask 022
    mkdir "$work/bad-tree" "$work/canary"
    ln -s "$work/canary" "$work/bad-tree/input"
    install -D -m 0755 "$here/aster-media" "$work/bad-tree/usr/local/bin/aster-media"
    umoci init --layout "$work/unsafe"
    umoci new --image "$work/unsafe:media"
    tar -C "$work/bad-tree" -cf "$work/bad.tar" .
    umoci raw add-layer --image "$work/unsafe:media" "$work/bad.tar"
    wrong=$(printf '%064d' 0)
    unsafe=$(skopeo inspect --raw "oci:$work/unsafe:media" | sha256sum | cut -d' ' -f1)
    expect_refused "$wrong" "expected the pinned platform manifest"
    expect_refused "$unsafe" "expected real directory"
    [[ $(stat -c %a "$work/canary") == 755 ]]

    mkdir "$work/tree"
    python3 -I - "$work/tree" <<'PY'
import re, shutil, subprocess, sys, sysconfig
from pathlib import Path

tree = Path(sys.argv[1])
def copy(src, dest=None):
    target = tree / str(dest or src).lstrip("/")
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, target)
        target.chmod(0o755 if Path(src).stat().st_mode & 0o111 else 0o644)

def shared_libraries(path):
    # Only inspect packaged runner binaries. Never invoke ldd on an image file.
    output = subprocess.check_output(["ldd", str(path)], text=True)
    if "not found" in output:
        sys.exit(f"missing library for {path}")
    for lib in re.findall(r"\s(/[^\s]+)\s+\(", output):
        copy(lib)

for name in ("sh", "cat", "grep", "ls", "id", "true", "uname", "test", "sleep", "dmesg",
             "python3", "ffmpeg", "ffprobe"):
    binary = shutil.which(name)
    if binary is None:
        sys.exit(f"missing runner tool: {name}")
    copy(binary, "/usr/bin/" + name)
    shared_libraries(binary)

(tree / "bin").symlink_to("usr/bin")
stdlib = Path(sysconfig.get_path("stdlib"))
for path in stdlib.rglob("*"):
    if not path.is_file() or path.is_symlink() or path.suffix not in {".py", ".so"}:
        continue
    copy(path)
    if path.suffix == ".so":
        shared_libraries(path)
PY
    install -D -m 0755 "$here/aster-media" "$work/tree/usr/local/bin/aster-media"
    layout=$work/fixture
    umoci init --layout "$layout"
    umoci new --image "$layout:media"
    tar --owner=0 --group=0 -C "$work/tree" -cf "$work/layer.tar" .
    umoci raw add-layer --image "$layout:media" "$work/layer.tar"
    digest=$(skopeo inspect --raw "oci:$layout:media" | sha256sum | cut -d' ' -f1)
    install_rootfs "oci:$layout:media" "$digest"
    root=/var/lib/aster-media/images/$digest/rootfs
    [[ -x $root/usr/local/bin/aster-media ]]
    for dir in input output tmp dev proc sys; do
        [[ -d $root/$dir && ! -L $root/$dir ]]
    done
    insecure=$(find "$root" \( ! -uid 0 -o ! -gid 0 -o \( ! -type l -perm /6022 \) \) -print -quit)
    [[ -z $insecure ]]
} >&2
printf '%s\n' "$digest"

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

{
    umask 022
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
} >&2
printf '%s\n' "$digest"

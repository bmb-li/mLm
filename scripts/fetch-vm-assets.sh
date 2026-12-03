#!/usr/bin/env bash
#
# Fetch the binaries and root filesystem that the embedded VM needs.
#
# Two artefacts are produced:
#
#   android/app/src/main/jniLibs/arm64-v8a/libproot.so
#   android/app/src/main/jniLibs/arm64-v8a/libprootloader.so
#   android/app/src/main/jniLibs/arm64-v8a/libtalloc.so
#   android/app/src/main/jniLibs/arm64-v8a/libandroid-shmem.so
#       proot + its loader and libraries, taken from Termux packages and
#       renamed to lib*.so so Android extracts them into the native library
#       directory with execute permission (W^X workaround).
#
#   android/app/src/main/assets/vm/rootfs.tgz
#       A minimal Ubuntu Base arm64 root filesystem. Not committed because of
#       its size; run this script once before building the APK. The .tgz name
#       (rather than .tar.gz) matters: AGP silently gunzips any asset ending in
#       .gz, which would ship an uncompressed tarball.
#
# Usage: scripts/fetch-vm-assets.sh [--force]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JNI_DIR="$ROOT/android/app/src/main/jniLibs/arm64-v8a"
ROOTFS_DIR="$ROOT/android/app/src/main/assets/vm"
ROOTFS_FILE="$ROOTFS_DIR/rootfs.tgz"

TERMUX_REPO="https://packages.termux.dev/apt/termux-main"
DEB_ARCH="aarch64"
UBUNTU_ROOTFS="https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.3-base-arm64.tar.gz"

FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

log() { printf '  %s\n' "$*"; }

fetch_pkg() {
  local name="$1" dest="$2"
  local filename
  filename="$(awk -v pkg="^Package: ${name}$" '
    $0 ~ pkg { in_pkg=1; next }
    in_pkg && /^Package:/ { in_pkg=0 }
    in_pkg && /^Filename:/ { print $2; exit }
  ' "$TMP_DIR/Packages")"

  if [ -z "$filename" ]; then
    echo "ERROR: package '$name' not found in the Termux index" >&2
    exit 1
  fi

  log "downloading ${name}"
  curl -fsSL --retry 3 --retry-all-errors "${TERMUX_REPO}/${filename}" -o "$TMP_DIR/${name}.deb"
  mkdir -p "$dest"
  dpkg-deb -x "$TMP_DIR/${name}.deb" "$dest"
}

echo "==> proot runtime (arm64)"
mkdir -p "$JNI_DIR"
if [ "$FORCE" = "0" ] && [ -f "$JNI_DIR/libproot.so" ] && [ -f "$JNI_DIR/libprootloader.so" ]; then
  log "already present (use --force to refresh)"
else
  curl -fsSL --retry 3 --retry-all-errors \
    "${TERMUX_REPO}/dists/stable/main/binary-${DEB_ARCH}/Packages" -o "$TMP_DIR/Packages"

  fetch_pkg proot "$TMP_DIR/proot"
  fetch_pkg libtalloc "$TMP_DIR/talloc"
  fetch_pkg libandroid-shmem "$TMP_DIR/shmem"

  proot_bin="$(find "$TMP_DIR/proot" -path '*/bin/proot' -type f | head -1)"
  loader="$(find "$TMP_DIR/proot" -name loader -not -name loader32 -type f | head -1)"
  loader32="$(find "$TMP_DIR/proot" -name loader32 -type f | head -1)"
  talloc_lib="$(find "$TMP_DIR/talloc" -name 'libtalloc.so*' -type f | head -1)"
  shmem_lib="$(find "$TMP_DIR/shmem" -name 'libandroid-shmem.so*' -type f | head -1)"

  [ -n "$proot_bin" ] || { echo "ERROR: proot binary missing" >&2; exit 1; }
  [ -n "$loader" ] || { echo "ERROR: proot loader missing" >&2; exit 1; }
  [ -n "$talloc_lib" ] || { echo "ERROR: libtalloc missing" >&2; exit 1; }
  [ -n "$shmem_lib" ] || { echo "ERROR: libandroid-shmem missing" >&2; exit 1; }

  install -m 0755 "$proot_bin" "$JNI_DIR/libproot.so"
  install -m 0755 "$loader" "$JNI_DIR/libprootloader.so"
  install -m 0755 "$talloc_lib" "$JNI_DIR/libtalloc.so"
  install -m 0755 "$shmem_lib" "$JNI_DIR/libandroid-shmem.so"
  if [ -n "$loader32" ]; then
    install -m 0755 "$loader32" "$JNI_DIR/libprootloader32.so"
  fi
  log "installed: $(ls "$JNI_DIR" | tr '\n' ' ')"
fi

echo "==> root filesystem (ubuntu-base arm64)"
mkdir -p "$ROOTFS_DIR"
if [ "$FORCE" = "0" ] && [ -s "$ROOTFS_FILE" ]; then
  log "already present: $(du -h "$ROOTFS_FILE" | cut -f1)"
else
  log "downloading $(basename "$UBUNTU_ROOTFS") (~30 MB)"
  curl -fL --retry 3 --retry-all-errors "$UBUNTU_ROOTFS" -o "$ROOTFS_FILE.part"
  mv "$ROOTFS_FILE.part" "$ROOTFS_FILE"
  log "saved: $(du -h "$ROOTFS_FILE" | cut -f1)"
fi

echo "==> done"
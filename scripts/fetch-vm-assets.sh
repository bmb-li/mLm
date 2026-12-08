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
#   android/app/src/vmAssets/vm/rootfs.tgz (merged into assets at build time)
#       A minimal Ubuntu Base arm64 root filesystem. Not committed because of
#       its size; run this script once before building the APK. The .tgz name
#       (rather than .tar.gz) matters: AGP silently gunzips any asset ending in
#       .gz, which would ship an uncompressed tarball.
#
# Usage: scripts/fetch-vm-assets.sh [--force]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JNI_DIR="$ROOT/android/app/src/main/jniLibs/arm64-v8a"
ROOTFS_DIR="$ROOT/android/app/src/vmAssets/vm"
ROOTFS_FILE="$ROOTFS_DIR/rootfs.tgz"
AGENT_FILE="$ROOTFS_DIR/zeroclaw"
WEB_FILE="$ROOTFS_DIR/web.tgz"

TERMUX_REPO="https://packages.termux.dev/apt/termux-main"
DEB_ARCH="aarch64"
UBUNTU_ROOTFS="https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.3-base-arm64.tar.gz"
# Static musl build: it runs inside the glibc Ubuntu guest, so the Android
# (bionic) build would not work here.
AGENT_URL="https://gh-proxy.com/https://github.com/zeroclaw-labs/zeroclaw/releases/latest/download/zeroclaw-aarch64-unknown-linux-musl.tar.gz"

FORCE=0
WITH_AGENT=1
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --no-agent) WITH_AGENT=0 ;;
  esac
done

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

if [ "$WITH_AGENT" = "1" ]; then
  echo "==> agent runtime (zeroclaw, musl static)"
  if [ "$FORCE" = "0" ] && [ -s "$AGENT_FILE" ] && [ -s "$WEB_FILE" ]; then
    log "already present: $(du -h "$AGENT_FILE" | cut -f1)"
  else
    log "downloading zeroclaw aarch64 musl (~35 MB)"
    curl -fL --retry 3 --retry-all-errors "$AGENT_URL" -o "$TMP_DIR/zeroclaw.tar.gz"
    # The release archive also carries the prebuilt dashboard (web/dist), which
    # the gateway serves from a directory (gateway.web_dist_dir). Shipping it as
    # plain files means restyling needs no rebuild of the Rust binary.
    tar -xzf "$TMP_DIR/zeroclaw.tar.gz" -C "$TMP_DIR"
    if [ -f "$TMP_DIR/zeroclaw" ]; then
      install -m 0755 "$TMP_DIR/zeroclaw" "$AGENT_FILE"
      log "installed: $(du -h "$AGENT_FILE" | cut -f1)"
    else
      echo "WARN: zeroclaw binary not found inside the release archive" >&2
    fi
    if [ -d "$TMP_DIR/web/dist" ]; then
      rm -f "$WEB_FILE"
      tar -czf "$WEB_FILE" -C "$TMP_DIR/web" dist
      log "dashboard: $(du -h "$WEB_FILE" | cut -f1)"
    else
      echo "WARN: web/dist not present in the release archive" >&2
    fi
  fi
else
  log "skipping agent runtime (--no-agent)"
fi

echo "==> done"
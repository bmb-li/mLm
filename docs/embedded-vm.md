# Embedded VM assets

The in-app Linux sandbox is a proot + Ubuntu rootfs pair that lives entirely
inside mLm's private storage: one app, one uid, no external Termux install.
Neither the rootfs nor the proot binaries are committed to git (the repository
ignores `*.so` and `assets/`), so run the fetch script once per clone.

| File | Origin | Licence | Committed |
| --- | --- | --- | --- |
| `rootfs.tar.gz` | [Ubuntu Base 24.04 arm64](https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/) | Ubuntu component licences (GPL-compatible mix) | no — fetch it |
| `zeroclaw` (optional) | [zeroclaw-labs/zeroclaw](https://github.com/zeroclaw-labs/zeroclaw) `aarch64-unknown-linux-musl` build | MIT OR Apache-2.0 | no — fetch it |

Everything else lives in `android/app/src/main/jniLibs/arm64-v8a/`:

| File | Origin | Licence |
| --- | --- | --- |
| `libproot.so` | Termux `proot` package, renamed so Android extracts it with +x | GPL-2.0 |
| `libprootloader.so`, `libprootloader32.so` | same package | GPL-2.0 |
| `libtalloc.so` | Termux `libtalloc` package | LGPL-3.0-or-later |
| `libandroid-shmem.so` | Termux `libandroid-shmem` package | Apache-2.0 |

Run `scripts/fetch-vm-assets.sh` once per clone to download the rootfs (and drop
a `zeroclaw` binary here if you want the agent pre-installed).

proot and the rootfs programs are separate executables started as child
processes of this app, not linked into it; sources are available from the
upstream projects listed above.
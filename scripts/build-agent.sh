#!/bin/sh
# 把 mLm-agent 交叉编译成 Android/arm64 的静态二进制，并打包成 VM 资产。
#
#   ./scripts/build-agent.sh                    # 用 ../mLm-agent 作为源码
#   MLM_AGENT_SRC=/path/to/mLm-agent ./scripts/build-agent.sh
#
# 产物：android/app/src/vmAssets/vm/agent.tgz
#   内含 mlm-agent（静态 ELF，proot 里不需要任何 .so）、src/、Makefile、示例插件。
#
# 静态链接的原因：proot 的 rootfs 里没有 /system/bin/linker64，动态的 bionic
# 二进制跑不起来；静态 ELF 对内核来说就是普通可执行文件，进 proot 也能跑。
set -e
cd "$(dirname "$0")/.."
ROOT=$(pwd)

SRC=${MLM_AGENT_SRC:-$ROOT/../mLm-agent}
[ -f "$SRC/src/agent.c" ] || { echo "找不到源码：$SRC/src/agent.c" >&2; exit 1; }

# NDK：优先用环境变量，其次挑安装目录里版本号最大的
find_ndk() {
    if [ -n "$ANDROID_NDK_HOME" ] && [ -d "$ANDROID_NDK_HOME" ]; then
        echo "$ANDROID_NDK_HOME"
        return
    fi
    for base in "$ANDROID_HOME/ndk" "$HOME/Android/sdk/ndk" "$HOME/Library/Android/sdk/ndk"; do
        [ -d "$base" ] || continue
        ls -1 "$base" | sort -V | tail -1 | sed "s|^|$base/|"
        return
    done
}
NDK=$(find_ndk)
[ -n "$NDK" ] && [ -d "$NDK" ] || { echo "找不到 Android NDK（设置 ANDROID_NDK_HOME）" >&2; exit 1; }

TOOLCHAIN=$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin
CC=$TOOLCHAIN/aarch64-linux-android21-clang
STRIP=$TOOLCHAIN/llvm-strip
[ -x "$CC" ] || { echo "找不到编译器：$CC" >&2; exit 1; }

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
DEST="$STAGE/mlm-agent"

echo "==> 编译（$NDK）"
$CC -O2 -static -std=c11 -D_GNU_SOURCE \
    -o "$DEST" "$SRC"/src/agent.c "$SRC"/src/json.c "$SRC"/src/http.c "$SRC"/src/plugins.c
[ -x "$STRIP" ] && $STRIP "$DEST" 2>/dev/null || true

# 源码一并下发给 VM，这样智能体能自己改自己、自己重编（self_build）
mkdir -p "$STAGE/src" "$STAGE/plugins"
cp "$SRC"/src/*.c "$SRC"/src/*.h "$STAGE/src/"
cp "$SRC"/Makefile "$STAGE/Makefile"
[ -f "$SRC/README.md" ] && cp "$SRC/README.md" "$STAGE/README.md"
[ -d "$SRC/plugins/hello" ] && cp -r "$SRC"/plugins/hello "$STAGE/plugins/"
# 设备能力桥 CLI（在 VM 里执行 mlm-device <command>，通过 127.0.0.1:8890 调手机硬件）
cp "$ROOT/scripts/vm/mlm-device" "$STAGE/mlm-device"
chmod 0755 "$DEST" "$STAGE/mlm-device"

OUT_DIR="$ROOT/android/app/src/vmAssets/vm"
mkdir -p "$OUT_DIR"
# Android 的 TarExtractor 不还原权限，Kotlin 侧会补 chmod，这里保留属主信息即可
tar -czf "$OUT_DIR/agent.tgz" -C "$STAGE" .

echo "==> 产物：$OUT_DIR/agent.tgz（$(du -h "$OUT_DIR/agent.tgz" | cut -f1)）"
echo "    二进制：$(stat -c %s "$DEST") 字节，静态链接：$(file -b "$DEST" | cut -d, -f1-3)"

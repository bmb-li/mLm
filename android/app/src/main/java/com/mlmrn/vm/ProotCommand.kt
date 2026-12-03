package com.mlmrn.vm

import android.content.Context
import java.io.File

/**
 * Builds the proot invocation that gives the guest a root-looking view of an
 * unprivileged Ubuntu rootfs.
 *
 * The flags mirror proot-distro's `run_proot_cmd()`/`command_login()`: they are
 * the ones proven to work on Android 10+ without root, where several syscalls
 * (/proc reads, getcwd, mkdirat) need help from bind mounts and a faked kernel
 * release.
 */
class ProotCommand(context: Context, private val paths: VmPaths) {

    private val nativeLibDir: String = context.applicationInfo.nativeLibraryDir

    private val prootBinary: File = File(nativeLibDir, "libproot.so")
    private val prootLoader: File = File(nativeLibDir, "libprootloader.so")
    private val prootLoader32: File = File(nativeLibDir, "libprootloader32.so")

    companion object {
        const val FAKE_KERNEL_RELEASE = "6.8.0-PRoot-mLm"
        private const val GUEST_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    }

    /**
     * proot links against `libtalloc.so.2` (SONAME), while Android only ships
     * our renamed `libtalloc.so`. A copy under the SONAME name lives in the
     * config dir, which we put first on the loader path.
     */
    fun prepareRuntime() {
        paths.ensure()
        val source = File(nativeLibDir, "libtalloc.so")
        val target = File(paths.config, "libtalloc.so.2")
        if (source.exists() && (!target.exists() || target.length() != source.length())) {
            source.copyTo(target, overwrite = true)
            target.setReadable(true, false)
            target.setExecutable(true, false)
        }
    }

    fun environment(): Map<String, String> = mapOf(
        // proot needs a writable scratch directory for its own state.
        "PROOT_TMP_DIR" to paths.tmp.absolutePath,
        "PROOT_LOADER" to prootLoader.absolutePath,
        "PROOT_LOADER_32" to prootLoader32.absolutePath,
        // Config dir first so libtalloc.so.2 resolves.
        "LD_LIBRARY_PATH" to "${paths.config.absolutePath}:$nativeLibDir",
    )

    fun build(guestCommand: String): List<String> {
        val argv = mutableListOf<String>()
        argv.add(prootBinary.absolutePath)

        // Fake root identity + login-like environment.
        argv.add("--root-id")
        argv.add("--kill-on-exit")
        argv.add("--sysvipc")
        argv.add("--kernel-release=$FAKE_KERNEL_RELEASE")
        // Android denies link() for app data, which breaks dpkg ("error creating
        // new backup file '/var/lib/dpkg/status-old': Permission denied").
        // proot's link2symlink emulates hard links with symlinks; verified on a
        // Redmi K70 Pro: apt-get install succeeds with it and fails without it.
        argv.add("--link2symlink")
        argv.add("-r")
        argv.add(paths.rootfs.absolutePath)
        argv.add("-w")
        argv.add("/root")

        // Core device mounts that make the guest behave like a normal Linux.
        bind(argv, "/dev", "/dev")
        bind(argv, "/dev/urandom", "/dev/random")
        bind(argv, "/proc", "/proc")
        bind(argv, "/proc/self/fd", "/dev/fd")
        bind(argv, "/proc/self/fd/0", "/dev/stdin")
        bind(argv, "/proc/self/fd/1", "/dev/stdout")
        bind(argv, "/proc/self/fd/2", "/dev/stderr")
        bind(argv, "/sys", "/sys")

        // Android restricts several /proc entries, so proot-distro bind mounts
        // static stand-ins. Keep the list short but sufficient for apt/dpkg.
        bindIfExists(argv, File(paths.procFakes, "loadavg"), "/proc/loadavg")
        bindIfExists(argv, File(paths.procFakes, "stat"), "/proc/stat")
        bindIfExists(argv, File(paths.procFakes, "uptime"), "/proc/uptime")
        bindIfExists(argv, File(paths.procFakes, "version"), "/proc/version")
        bindIfExists(argv, File(paths.procFakes, "vmstat"), "/proc/vmstat")
        bindIfExists(argv, File(paths.procFakes, "cap_last_cap"), "/proc/sys/kernel/cap_last_cap")
        bindIfExists(argv, File(paths.procFakes, "max_user_watches"), "/proc/sys/fs/inotify/max_user_watches")
        bindIfExists(argv, File(paths.procFakes, "fips_enabled"), "/proc/sys/crypto/fips_enabled")
        bindIfExists(argv, File(paths.sysFakes, "empty"), "/sys/fs/selinux")

        // apt/dpkg need a resolvable /etc/resolv.conf and a writable /dev/shm.
        bindIfExists(argv, paths.resolvedConf, "/etc/resolv.conf")
        bindIfExists(argv, paths.tmp, "/dev/shm")

        // Shared workspace, visible to the agent as /root/home.
        bindIfExists(argv, paths.home, "/root/home")

        // Optional shared storage, only when the user granted it to the app.
        val storage = File("/storage/emulated/0")
        if (storage.canRead()) {
            bind(argv, "/storage", "/storage")
            bind(argv, storage.absolutePath, "/sdcard")
        }

        argv.add("/usr/bin/env")
        argv.add("-i")
        argv.add("HOME=/root")
        argv.add("TERM=xterm-256color")
        argv.add("LANG=C.UTF-8")
        argv.add("LC_ALL=C.UTF-8")
        argv.add("PATH=$GUEST_PATH")
        argv.add("/bin/bash")
        argv.add("-lc")
        argv.add(guestCommand)
        return argv
    }

    private fun bind(argv: MutableList<String>, source: String, dest: String) {
        val file = File(source)
        if (!file.exists()) return
        argv.add("--bind=$source:$dest")
    }

    private fun bindIfExists(argv: MutableList<String>, source: File, dest: String) {
        if (!source.exists()) return
        argv.add("--bind=${source.absolutePath}:$dest")
    }
}
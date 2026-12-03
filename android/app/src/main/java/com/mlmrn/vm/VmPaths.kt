package com.mlmrn.vm

import android.content.Context
import java.io.File

/**
 * Directory layout for the embedded VM. Everything lives inside the app's
 * private storage, so no permissions are needed and no other app can read it.
 *
 *   files/vm/root     extracted Ubuntu root filesystem (proot -r target)
 *   files/vm/home     shared home, bind mounted at /root/home
 *   files/vm/tmp      scratch space, bind mounted at /dev/shm
 *   files/vm/config   generated config (resolv.conf, fake /proc, fake /sys)
 *   files/vm/logs     guest command output
 */
class VmPaths(context: Context) {
    private val base: File = File(context.filesDir, "vm")

    val rootfs: File = File(base, "root")
    val home: File = File(base, "home")
    val tmp: File = File(base, "tmp")
    val config: File = File(base, "config")
    val logs: File = File(base, "logs")
    val procFakes: File = File(config, "proc")
    val sysFakes: File = File(config, "sys")

    val resolvedConf: File = File(config, "resolv.conf")
    val agentLog: File = File(logs, "agent.log")
    val installLog: File = File(logs, "install.log")

    fun ensure() {
        listOf(base, home, tmp, logs, config, procFakes, sysFakes).forEach { it.mkdirs() }
    }

    /** Resolve a guest absolute path into the host filesystem. */
    fun guest(path: String): File = File(rootfs, path.trimStart('/'))

    fun isInstalled(): Boolean {
        return File(rootfs, "usr/bin/bash").exists() || File(rootfs, "bin/bash").exists()
    }

    fun sizeBytes(): Long {
        if (!rootfs.exists()) return 0
        var total = 0L
        rootfs.walkTopDown().forEach { if (it.isFile) total += it.length() }
        return total
    }
}
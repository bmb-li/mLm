package com.mlmrn.vm

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.os.Build
import java.io.BufferedInputStream
import java.io.File
import java.io.InputStream
import java.util.zip.GZIPInputStream

/**
 * Unpacks the bundled rootfs and makes it usable under proot.
 *
 * Everything here is derived from what proot-distro does on a real device,
 * minus the parts we do not need (no services, no Node/npm, no fake display).
 */
class VmInstaller(
    private val context: Context,
    private val paths: VmPaths,
    private val onProgress: (stage: String, percent: Int) -> Unit = { _, _ -> },
) {

    companion object {
        /**
         * AGP gunzips assets whose name ends in `.gz`, so the bundled rootfs is
         * shipped as `.tgz`. The other names are accepted for older builds and
         * for a tarball dropped in by hand.
         */
        val ROOTFS_ASSETS = listOf("vm/rootfs.tgz", "vm/rootfs.tar.gz", "vm/rootfs.tar")
        const val ASSET_AGENT = "vm/zeroclaw"
        private const val AGENT_PATH = "usr/local/bin/zeroclaw"
    }

    fun install() {
        paths.ensure()
        onProgress("extracting", 5)

        // A failed install must not leave a half-written tree behind.
        if (paths.rootfs.exists()) paths.rootfs.deleteRecursively()
        paths.rootfs.mkdirs()

        openRootfs().use { tarStream ->
            TarExtractor.extract(tarStream, paths.rootfs) { stats ->
                if (stats.files % 500 == 0) onProgress("extracting", 5 + (stats.files / 200))
            }
        }

        if (!paths.isInstalled()) {
            throw IllegalStateException("rootfs extracted but bash is missing")
        }

        onProgress("configuring", 70)
        writeResolvConf()
        writeFakeProc()
        writeAptConfig()
        writeDpkgConfig()
        writeSystemFiles()
        registerUser()
        installCaCertificates()
        installAgentBinary()
        fixPermissions()

        onProgress("ready", 100)
    }

    /** Open the bundled rootfs, transparently gunzipping it when needed. */
    private fun openRootfs(): InputStream {
        for (name in ROOTFS_ASSETS) {
            val raw = try {
                context.assets.open(name)
            } catch (_: Throwable) {
                continue
            }
            val buffered = BufferedInputStream(raw, 256 * 1024)
            buffered.mark(2)
            val first = buffered.read()
            val second = buffered.read()
            buffered.reset()
            return if (first == 0x1f && second == 0x8b) {
                GZIPInputStream(buffered, 256 * 1024)
            } else {
                buffered
            }
        }
        throw IllegalStateException(
            "rootfs asset is missing; run scripts/fetch-vm-assets.sh and rebuild",
        )
    }

    /** DNS from the active network, with a public fallback. */
    private fun writeResolvConf() {
        val content = try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val link: LinkProperties? = cm?.activeNetwork?.let { cm.getLinkProperties(it) }
            val servers = link?.dnsServers?.mapNotNull { it.hostAddress }.orEmpty()
            if (servers.isEmpty()) {
                "nameserver 8.8.8.8\nnameserver 1.1.1.1\n"
            } else {
                servers.joinToString("\n") { "nameserver $it" } + "\nnameserver 8.8.8.8\n"
            }
        } catch (_: Throwable) {
            "nameserver 8.8.8.8\nnameserver 1.1.1.1\n"
        }
        paths.resolvedConf.writeText(content)
        paths.guest("etc/resolv.conf").apply {
            parentFile?.mkdirs()
            writeText(content)
        }
    }

    /**
     * Android hides several /proc entries from apps, which makes tools like
     * apt and pip misbehave. proot-distro bind mounts static replacements.
     */
    private fun writeFakeProc() {
        paths.procFakes.mkdirs()
        paths.sysFakes.mkdirs()

        File(paths.procFakes, "loadavg").writeText("0.10 0.06 0.02 1/512 1024\n")
        File(paths.procFakes, "uptime").writeText("1234.00 987.00\n")
        File(paths.procFakes, "stat").writeText(
            "cpu  1000 0 800 20000 100 100 100 0 0 0\n" +
                "cpu0 250 0 200 5000 25 25 25 0 0 0\n" +
                "cpu1 250 0 200 5000 25 25 25 0 0 0\n" +
                "cpu2 250 0 200 5000 25 25 25 0 0 0\n" +
                "cpu3 250 0 200 5000 25 25 25 0 0 0\n" +
                "ctxt 100000\nbtime 1700000000\nprocesses 1000\n" +
                "procs_running 1\nprocs_blocked 0\n",
        )
        File(paths.procFakes, "version").writeText(
            "Linux version ${ProotCommand.FAKE_KERNEL_RELEASE} (proot@mlm) " +
                "(gcc version 13.2.0) #1 SMP\n",
        )
        File(paths.procFakes, "vmstat").writeText(
            "nr_free_pages 100000\nnr_zone_inactive_anon 1000\nnr_zone_active_anon 1000\n" +
                "nr_zone_inactive_file 1000\nnr_zone_active_file 1000\npgpgin 1000\npgpgout 1000\n",
        )
        File(paths.procFakes, "cap_last_cap").writeText("40\n")
        File(paths.procFakes, "max_user_watches").writeText("8192\n")
        // libgcrypt aborts when this is unreadable; apt's https method links it.
        File(paths.procFakes, "fips_enabled").writeText("0\n")
        File(paths.sysFakes, "empty").writeText("")
    }

    private fun writeAptConfig() {
        val dir = paths.guest("etc/apt/apt.conf.d")
        dir.mkdirs()
        File(dir, "99-mlm-proot").writeText(
            // proot fakes UID 0 via ptrace but cannot intercept setresuid, so
            // apt's sandbox user switch would fail with EPERM.
            "APT::Sandbox::User \"root\";\n" +
                "Dpkg::Use-Pty \"0\";\n" +
                "Dpkg::Options { \"--force-confnew\"; \"--force-overwrite\"; };\n" +
                "Acquire::Retries \"3\";\n",
        )
    }

    private fun writeDpkgConfig() {
        val dir = paths.guest("etc/dpkg/dpkg.cfg.d")
        dir.mkdirs()
        File(dir, "99-mlm-proot").writeText(
            "force-unsafe-io\nno-debsig\nforce-overwrite\nforce-depends\nforce-statoverride-add\n",
        )
        paths.guest("var/lib/dpkg/statoverride").apply {
            parentFile?.mkdirs()
            if (exists()) writeText("")
        }
    }

    private fun writeSystemFiles() {
        val hosts = paths.guest("etc/hosts")
        hosts.parentFile?.mkdirs()
        if (!hosts.exists() || !hosts.readText().contains("localhost")) {
            hosts.writeText("127.0.0.1 localhost localhost.localdomain\n::1 localhost ip6-localhost\n")
        }

        val machineId = paths.guest("etc/machine-id")
        machineId.parentFile?.mkdirs()
        if (!machineId.exists()) machineId.writeText("0123456789abcdef0123456789abcdef\n")

        // Services must not try to start while packages are configured.
        val policy = paths.guest("usr/sbin/policy-rc.d")
        policy.parentFile?.mkdirs()
        policy.writeText("#!/bin/sh\nexit 101\n")
        policy.setExecutable(true, false)

        listOf("tmp", "var/tmp", "root", "root/home").forEach { rel ->
            paths.guest(rel).mkdirs()
        }
        paths.guest("tmp").apply {
            setReadable(true, false)
            setWritable(true, false)
            setExecutable(true, false)
        }
    }

    /**
     * dpkg and apt read the user database; add the Android app uid so scripts
     * that call `id -u` or chown do not fail.
     */
    private fun registerUser() {
        val uid = android.os.Process.myUid()
        val name = "aid_android"

        paths.guest("etc/passwd").appendIfMissing(name, "$name:x:$uid:$uid:Android:/root:/bin/bash\n")
        paths.guest("etc/shadow").appendIfMissing(name, "$name:*:19000:0:99999:7:::\n")
        paths.guest("etc/group").appendIfMissing(name, "$name:x:$uid:\n")
        paths.guest("etc/group").appendIfMissing("aid_inet", "aid_inet:x:3003:\n")
        paths.guest("etc/gshadow").appendIfMissing(name, "$name:*::\n")
    }

    /**
     * ubuntu-base ships no trust store, so HTTPS (git clone, pip, curl) fails
     * with "error setting certificate file". Android's own CA directory is
     * world readable, so bundle it once instead of asking apt for
     * ca-certificates (which would need a network round trip during install).
     */
    private fun installCaCertificates() {
        val target = paths.guest("etc/ssl/certs/ca-certificates.crt")
        if (target.exists() && target.length() > 0) return

        val sources = listOf(
            File("/system/etc/security/cacerts"),
            File("/apex/com.android.conscrypt/cacerts"),
        )
        val pem = StringBuilder()
        for (dir in sources) {
            val files = dir.listFiles() ?: continue
            files.sortedBy { it.name }.forEach { file ->
                if (!file.isFile) return@forEach
                try {
                    val text = file.readText()
                    if (text.contains("BEGIN CERTIFICATE")) pem.append(text.trimEnd()).append('\n')
                } catch (_: Throwable) {
                }
            }
            if (pem.isNotEmpty()) break
        }

        if (pem.isEmpty()) return
        target.parentFile?.mkdirs()
        target.writeText(pem.toString())
        target.setReadable(true, false)
    }

    private fun installAgentBinary() {
        val target = paths.guest(AGENT_PATH)
        try {
            context.assets.open(ASSET_AGENT).use { input ->
                target.parentFile?.mkdirs()
                target.outputStream().use { out -> input.copyTo(out, 256 * 1024) }
            }
            target.setReadable(true, false)
            target.setExecutable(true, false)
        } catch (_: Throwable) {
            // The agent binary is optional: the VM still works as a shell.
        }
    }

    /** Java cannot restore every mode bit, so make the usual suspects runnable. */
    private fun fixPermissions() {
        val execDirs = listOf(
            "usr/bin", "usr/sbin", "usr/local/bin", "usr/local/sbin",
            "bin", "sbin", "usr/lib/apt/methods", "usr/lib/dpkg",
        )
        for (rel in execDirs) {
            val dir = paths.guest(rel)
            if (!dir.isDirectory) continue
            dir.walkTopDown().forEach { file ->
                if (file.isFile && !isSymlink(file)) {
                    file.setReadable(true, false)
                    file.setExecutable(true, false)
                }
            }
        }
        listOf("usr/lib", "lib", "usr/lib64", "lib64").forEach { rel ->
            val dir = paths.guest(rel)
            if (!dir.isDirectory) return@forEach
            dir.walkTopDown().forEach { file ->
                if (file.isFile && file.name.contains(".so")) {
                    file.setReadable(true, false)
                    file.setExecutable(true, false)
                }
            }
        }
    }

    private fun isSymlink(file: File): Boolean = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            java.nio.file.Files.isSymbolicLink(file.toPath())
        } else {
            false
        }
    } catch (_: Throwable) {
        false
    }

    private fun File.appendIfMissing(marker: String, line: String) {
        parentFile?.mkdirs()
        val existing = if (exists()) readText() else ""
        if (!existing.contains(marker)) {
            appendText(if (existing.isEmpty() || existing.endsWith("\n")) line else "\n$line")
        }
    }
}
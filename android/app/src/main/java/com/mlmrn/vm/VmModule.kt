package com.mlmrn.vm

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import java.io.File

/**
 * JS bridge for the embedded VM.
 *
 * The native side deliberately knows nothing about agents or models: JS passes
 * the command to run, native runs it under proot and returns the output. That
 * keeps policy (which agent, which flags) in TypeScript where it is testable.
 */
class VmModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val paths = VmPaths(reactContext)
    private val runner = VmProcess(reactContext, paths)

    @Volatile
    private var agentProcess: Process? = null

    /** True when the live agent was started with stdin/stdout wired up. */
    @Volatile
    private var agentPiped: Boolean = false

    /** startAgentStdio 必须串行：并发调用会各起一个 proot，事件重复。 */
    private val agentStartLock = Any()

    /** 解包 agent 资产也要串行，避免两个 gzip 同时写同一个目录。 */
    private val agentAssetsLock = Any()

    companion object {
        const val EVENT_PROGRESS = "VmInstallProgress"
        const val EVENT_AGENT_STDOUT = "VmAgentStdout"

        /** agent 自己退出（崩溃/被系统杀掉）时发一次；被我们主动停掉时不发。 */
        const val EVENT_AGENT_EXIT = "VmAgentExit"
        const val EVENT_SHELL_OUTPUT = "VmShellOutput"
    }

    override fun getName(): String = "VmModule"

    /**
     * Remove stale lifecycle locks.
     *
     * zeroclaw writes lock files under .lifecycle/ and refuses to
     * start when one exists. A previous instance killed by the OS (or by us)
     * leaves the file behind, so clear it right before launching a replacement.
     */
    private fun clearStaleAgentLocks() {
        killStrayAgentProcesses()
        try {
            val dir = File(paths.rootfs, "root/.zeroclaw/data/.lifecycle")
            dir.listFiles()?.forEach { file ->
                if (file.name.endsWith(".lock")) file.delete()
            }
        } catch (_: Throwable) {
        }
    }

    /**
     * Kill agent processes left behind by a previous app run.
     *
     * The proot child is reparented to init when the app dies, so it keeps
     * running (and keeps the config lock). Only same-uid processes can be
     * killed, which is exactly the set we own.
     */
    /**
     * Kill terminal shells left over from a previous app run. Their proot trees
     * survive the app and pile up, which makes the whole VM feel stuck.
     * Only processes running our `script -qfc` wrapper are touched, so the
     * gateway keeps running.
     */
    private fun killStrayShellProcesses() {
        val self = android.os.Process.myPid()
        File("/proc").listFiles()?.forEach { dir ->
            val pid = dir.name.toIntOrNull() ?: return@forEach
            if (pid == self) return@forEach
            val cmdline = try {
                File(dir, "cmdline").readText().replace('\u0000', ' ').trim()
            } catch (_: Throwable) {
                return@forEach
            }
            if (cmdline.contains("script -qfc")) {
                try {
                    android.os.Process.killProcess(pid)
                } catch (_: Throwable) {
                }
            }
        }
        try { Thread.sleep(150) } catch (_: Throwable) {}
    }

    private fun killStrayAgentProcesses() {
        val self = android.os.Process.myPid()
        val proc = File("/proc")
        proc.listFiles()?.forEach { dir ->
            val pid = dir.name.toIntOrNull() ?: return@forEach
            if (pid == self) return@forEach
            val cmdline = try {
                File(dir, "cmdline").readText().replace('\u0000', ' ').trim()
            } catch (_: Throwable) {
                return@forEach
            }
            if (cmdline.isEmpty()) return@forEach
            if (cmdline.contains("zeroclaw") || cmdline.contains("libproot.so")) {
                try {
                    android.os.Process.killProcess(pid)
                } catch (_: Throwable) {
                }
            }
        }
        // Give the kernel a moment to release the lock holders.
        try { Thread.sleep(200) } catch (_: Throwable) {}
    }

    @ReactMethod
    fun getStatus(promise: Promise) {
        Thread {
            try {
                promise.resolve(statusMap())
            } catch (error: Throwable) {
                promise.reject("VM_STATUS_FAILED", error.message, error)
            }
        }.start()
    }

    @ReactMethod
    fun install(promise: Promise) {
        Thread {
            try {
                VmForegroundService.start(reactContext, "Installing sandbox")
                val installer = VmInstaller(reactContext, paths) { stage, percent ->
                    reactContext.emitDeviceEvent(
                        EVENT_PROGRESS,
                        Arguments.createMap().apply {
                            putString("stage", stage)
                            putInt("percent", percent)
                        },
                    )
                }
                installer.install()
                VmForegroundService.stop(reactContext)
                promise.resolve(statusMap())
            } catch (error: Throwable) {
                VmForegroundService.stop(reactContext)
                promise.reject("VM_INSTALL_FAILED", error.message ?: "install failed", error)
            }
        }.start()
    }

    /** Run a one-shot command inside the guest and wait for it. */
    @ReactMethod
    fun run(command: String, timeoutMs: Double, promise: Promise) {
        Thread {
            try {
                if (!paths.isInstalled()) {
                    promise.reject("VM_NOT_INSTALLED", "VM rootfs is not installed yet")
                    return@Thread
                }
                val result = runner.run(command, timeoutMs.toLong().coerceIn(1_000, 3_600_000))
                promise.resolve(
                    Arguments.createMap().apply {
                        putInt("exitCode", result.exitCode)
                        putString("output", result.output)
                        putBoolean("timedOut", result.timedOut)
                    },
                )
            } catch (error: Throwable) {
                promise.reject("VM_RUN_FAILED", error.message ?: "command failed", error)
            }
        }.start()
    }

    /**
     * Start a long-running guest command (the agent runtime) and stream its
     * output into files/vm/logs/agent.log. Returns the pid when it started.
     */
    @ReactMethod
    fun startDetached(command: String, promise: Promise) {
        Thread {
            try {
                if (!paths.isInstalled()) {
                    promise.reject("VM_NOT_INSTALLED", "VM rootfs is not installed yet")
                    return@Thread
                }
                if (agentProcess?.isAlive == true && !agentPiped) {
                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("running", true)
                            putInt("pid", 0)
                        },
                    )
                    return@Thread
                }
                // Replace a piped (ACP) instance: only one process may own the
                // agent's config state.
                agentProcess?.let { old ->
                    old.destroy()
                    if (!old.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) {
                        old.destroyForcibly()
                    }
                }
                agentProcess = null
                agentPiped = false

                clearStaleAgentLocks()
                VmForegroundService.start(reactContext, "Agent is running")
                val process = runner.startDetached(command, paths.agentLog)
                agentProcess = process
                agentPiped = false
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("running", true)
                        putInt("pid", pidOf(process))
                    },
                )
            } catch (error: Throwable) {
                promise.reject("VM_START_FAILED", error.message ?: "start failed", error)
            }
        }.start()
    }

    /**
     * Start the agent in ACP-stdio mode: stdout carries JSON-RPC, stdin is used
     * for requests, stderr goes to the log file.
     */
    @ReactMethod
    fun startAgentStdio(command: String, promise: Promise) {
        Thread {
            synchronized(agentStartLock) {
                try {
                    if (!paths.isInstalled()) {
                        promise.reject("VM_NOT_INSTALLED", "VM rootfs is not installed yet")
                        return@Thread
                    }
                    if (agentProcess?.isAlive == true && agentPiped) {
                        promise.resolve(
                            Arguments.createMap().apply {
                                putBoolean("running", true)
                                putInt("pid", 0)
                            },
                        )
                        return@Thread
                    }
                    // A previously started instance (e.g. gateway mode) owns the
                    // config state and is not wired to our pipes: replace it.
                    agentProcess?.let { old ->
                        old.destroy()
                        if (!old.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) {
                            old.destroyForcibly()
                        }
                    }
                    agentProcess = null
                    agentPiped = false

                    clearStaleAgentLocks()
                    VmForegroundService.start(reactContext, "Agent is running")
                    val process = runner.startWithPipes(command, paths.agentLog)
                    agentProcess = process
                    agentPiped = true

                    Thread {
                        try {
                            java.io.BufferedReader(java.io.InputStreamReader(process.inputStream)).use { reader ->
                                var line = reader.readLine()
                                while (line != null) {
                                    reactContext.emitDeviceEvent(
                                        EVENT_AGENT_STDOUT,
                                        Arguments.createMap().apply { putString("data", line) },
                                    )
                                    line = reader.readLine()
                                }
                            }
                        } catch (_: Throwable) {
                        } finally {
                            // stdout 到 EOF：进程退出了。被 stopDetached 主动停掉时
                            // agentPiped 已清空，所以不会误报。
                            if (agentPiped && agentProcess === process) {
                                agentPiped = false
                                agentProcess = null
                                VmForegroundService.stop(reactContext)
                                reactContext.emitDeviceEvent(
                                    EVENT_AGENT_EXIT,
                                    Arguments.createMap().apply { putBoolean("running", false) },
                                )
                            }
                        }
                    }.apply { isDaemon = true }.start()

                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("running", true)
                            putInt("pid", pidOf(process))
                        },
                    )
                } catch (error: Throwable) {
                    VmForegroundService.stop(reactContext)
                    promise.reject("VM_AGENT_START_FAILED", error.message ?: "start failed", error)
                }
                }
        }.start()
    }

    // ── interactive shell ────────────────────────────────────────────────
    @Volatile
    private var shellProcess: Process? = null

    @ReactMethod
    fun startShell(command: String, promise: Promise) {
        Thread {
            try {
                if (!paths.isInstalled()) {
                    promise.reject("VM_NOT_INSTALLED", "VM rootfs is not installed yet")
                    return@Thread
                }
                shellProcess?.let { old ->
                    try { old.destroy() } catch (_: Throwable) {}
                }
                killStrayShellProcesses()
                val process = runner.startShell(command)
                shellProcess = process
                Thread {
                    try {
                        java.io.BufferedReader(java.io.InputStreamReader(process.inputStream)).use { reader ->
                            val buffer = CharArray(4096)
                            var read: Int
                            while (reader.read(buffer).also { read = it } >= 0) {
                                reactContext.emitDeviceEvent(
                                    EVENT_SHELL_OUTPUT,
                                    Arguments.createMap().apply {
                                        putString("data", String(buffer, 0, read))
                                    },
                                )
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }.apply { isDaemon = true }.start()
                promise.resolve(true)
            } catch (error: Throwable) {
                promise.reject("VM_SHELL_START_FAILED", error.message, error)
            }
        }.start()
    }

    @ReactMethod
    fun writeShellInput(data: String, promise: Promise) {
        Thread {
            try {
                val process = shellProcess
                if (process == null || !process.isAlive) {
                    promise.reject("VM_SHELL_NOT_RUNNING", "shell is not running")
                    return@Thread
                }
                process.outputStream.write(data.toByteArray())
                process.outputStream.flush()
                promise.resolve(true)
            } catch (error: Throwable) {
                promise.reject("VM_SHELL_WRITE_FAILED", error.message, error)
            }
        }.start()
    }

    @ReactMethod
    fun stopShell(promise: Promise) {
        Thread {
            try {
                shellProcess?.let { process ->
                    process.destroy()
                    if (!process.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
                }
                shellProcess = null
                promise.resolve(true)
            } catch (error: Throwable) {
                promise.reject("VM_SHELL_STOP_FAILED", error.message, error)
            }
        }.start()
    }

    /** Send one JSON-RPC frame to the agent's stdin. */
    @ReactMethod
    fun writeAgentStdin(data: String, promise: Promise) {
        Thread {
            try {
                val process = agentProcess
                if (process == null || !process.isAlive) {
                    promise.reject("VM_AGENT_NOT_RUNNING", "agent is not running")
                    return@Thread
                }
                process.outputStream.write((data + "\n").toByteArray())
                process.outputStream.flush()
                promise.resolve(true)
            } catch (error: Throwable) {
                promise.reject("VM_AGENT_WRITE_FAILED", error.message, error)
            }
        }.start()
    }

    @ReactMethod
    fun stopDetached(promise: Promise) {
        Thread {
            try {
                val process = agentProcess
                if (process != null) {
                    process.destroy()
                    if (!process.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) {
                        process.destroyForcibly()
                    }
                }
                agentProcess = null
                agentPiped = false
                VmForegroundService.stop(reactContext)
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("running", false)
                    },
                )
            } catch (error: Throwable) {
                promise.reject("VM_STOP_FAILED", error.message ?: "stop failed", error)
            }
        }.start()
    }

    @ReactMethod
    fun isAgentRunning(promise: Promise) {
        promise.resolve(
            Arguments.createMap().apply {
                putBoolean("running", agentProcess?.isAlive == true)
            },
        )
    }

    @ReactMethod
    fun getAgentLog(lines: Double, promise: Promise) {
        Thread {
            try {
                val text = runner.tailLog(paths.agentLog, lines.toInt())
                promise.resolve(
                    Arguments.createMap().apply {
                        putString("log", text)
                    },
                )
            } catch (error: Throwable) {
                promise.reject("VM_LOG_FAILED", error.message, error)
            }
        }.start()
    }

    /**
     * Unpack assets/vm/web.tgz into the guest at /root/.zeroclaw/web.
     *
     * The gateway serves the dashboard from that directory
     * (`gateway.web_dist_dir`), so restyling it is a file copy, not a rebuild.
     */
    @ReactMethod
    fun installWebAssets(promise: Promise) {
        Thread {
            try {
                val target = File(paths.rootfs, "root/.zeroclaw/web")
                target.mkdirs()
                val stream = try {
                    reactContext.assets.open("vm/web.tgz")
                } catch (_: Throwable) {
                    promise.resolve(false)
                    return@Thread
                }
                stream.use { raw ->
                    java.io.BufferedInputStream(raw, 128 * 1024).use { buffered ->
                        java.util.zip.GZIPInputStream(buffered, 128 * 1024).use { gzip ->
                            TarExtractor.extract(gzip, target)
                        }
                    }
                }
                promise.resolve(File(target, "index.html").exists())
            } catch (error: Throwable) {
                promise.reject("VM_WEB_ASSETS_FAILED", error.message, error)
            }
        }.start()
    }

    /**
     * 把 assets/vm/agent.tgz 解包到 guest 的 /root/.mlm/agent。
     *
     * 里面是静态链接的 arm64 二进制 + 源码 + Makefile：二进制让 agent 开箱即用，
     * 源码让它在 VM 里改自己、自己重编（self_build）。解包后补上可执行位，
     * 因为 TarExtractor 不还原文件权限。
     */
    @ReactMethod
    fun installAgentAssets(force: Boolean, promise: Promise) {
        Thread {
            synchronized(agentAssetsLock) {
                try {
                    val target = File(paths.rootfs, "root/.mlm/agent")
                    target.mkdirs()
                    val binary = File(target, "mlm-agent")
                    // 同一个 APK 版本内只解包一次：智能体会改自己的 src/，
                    // 每次启动都覆盖会把它的改动抹掉。升级 APK 后才重新下发。
                    val marker = File(target, ".apk-version")
                    val version = appVersionCode()
                    if (!force && binary.exists() && marker.exists() && marker.readText().trim() == version) {
                        binary.setExecutable(true, false)
                        installDeviceCli(target)
                        promise.resolve(true)
                        return@Thread
                    }
                    val stream = try {
                        reactContext.assets.open("vm/agent.tgz")
                    } catch (_: Throwable) {
                        promise.resolve(false)
                        return@Thread
                    }
                    stream.use { raw ->
                        java.io.BufferedInputStream(raw, 128 * 1024).use { buffered ->
                            java.util.zip.GZIPInputStream(buffered, 128 * 1024).use { gzip ->
                                TarExtractor.extract(gzip, target)
                            }
                        }
                    }
                    binary.setExecutable(true, false)
                    installDeviceCli(target)
                    marker.writeText(version)
                    promise.resolve(binary.exists())
                } catch (error: Throwable) {
                    promise.reject("VM_AGENT_ASSETS_FAILED", error.message, error)
                }
                }
        }.start()
    }

    /** 把设备能力桥 CLI 装进 guest 的 /usr/local/bin（PATH 里有它）。 */
    private fun installDeviceCli(agentDir: File) {
        try {
            val src = File(agentDir, "mlm-device")
            if (!src.exists()) return
            src.setExecutable(true, false)
            val dest = File(paths.rootfs, "usr/local/bin/mlm-device")
            dest.parentFile?.mkdirs()
            src.copyTo(dest, overwrite = true)
            dest.setExecutable(true, false)
        } catch (_: Throwable) {
        }
    }

    /** 当前 APK 的 versionCode（老系统没有 longVersionCode）。 */
    private fun appVersionCode(): String {
        val info = reactContext.packageManager.getPackageInfo(reactContext.packageName, 0)
        val code = if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        return code.toString()
    }

    /** Read a file from the guest (used to merge the agent config). */
    @ReactMethod
    fun readGuestFile(relativePath: String, promise: Promise) {
        Thread {
            try {
                val clean = relativePath.trimStart('/')
                val target = File(paths.rootfs, clean)
                if (!target.canonicalPath.startsWith(paths.rootfs.canonicalPath)) {
                    promise.reject("VM_BAD_PATH", "path escapes the rootfs")
                    return@Thread
                }
                promise.resolve(if (target.exists()) target.readText() else null)
            } catch (error: Throwable) {
                promise.reject("VM_READ_FAILED", error.message, error)
            }
        }.start()
    }

    /** Write a file inside the guest (used to inject the agent config). */
    @ReactMethod
    fun writeGuestFile(relativePath: String, content: String, executable: Boolean, promise: Promise) {
        Thread {
            try {
                val clean = relativePath.trimStart('/')
                val target = File(paths.rootfs, clean)
                if (!target.canonicalPath.startsWith(paths.rootfs.canonicalPath)) {
                    promise.reject("VM_BAD_PATH", "path escapes the rootfs")
                    return@Thread
                }
                target.parentFile?.mkdirs()
                target.writeText(content)
                target.setReadable(true, false)
                if (executable) target.setExecutable(true, false)
                promise.resolve(target.absolutePath)
            } catch (error: Throwable) {
                promise.reject("VM_WRITE_FAILED", error.message, error)
            }
        }.start()
    }

    private fun statusMap(): WritableMap = Arguments.createMap().apply {
        putBoolean("installed", paths.isInstalled())
        putBoolean("agentRunning", agentProcess?.isAlive == true)
        putDouble("sizeBytes", paths.sizeBytes().toDouble())
        putString("rootDir", paths.rootfs.absolutePath)
        putString("logPath", paths.agentLog.absolutePath)
    }

    private fun pidOf(process: Process): Int {
        return try {
            val field = process.javaClass.getDeclaredField("pid")
            field.isAccessible = true
            field.getInt(process)
        } catch (_: Throwable) {
            0
        }
    }
}
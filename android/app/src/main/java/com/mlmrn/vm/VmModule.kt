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

    companion object {
        const val EVENT_PROGRESS = "VmInstallProgress"
        const val EVENT_AGENT_STDOUT = "VmAgentStdout"
    }

    override fun getName(): String = "VmModule"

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
                if (agentProcess?.isAlive == true) {
                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("running", true)
                            putInt("pid", 0)
                        },
                    )
                    return@Thread
                }
                VmForegroundService.start(reactContext, "Agent is running")
                val process = runner.startDetached(command, paths.agentLog)
                agentProcess = process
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
            try {
                if (!paths.isInstalled()) {
                    promise.reject("VM_NOT_INSTALLED", "VM rootfs is not installed yet")
                    return@Thread
                }
                if (agentProcess?.isAlive == true) {
                    promise.resolve(
                        Arguments.createMap().apply {
                            putBoolean("running", true)
                            putInt("pid", 0)
                        },
                    )
                    return@Thread
                }

                VmForegroundService.start(reactContext, "Agent is running")
                val process = runner.startWithPipes(command, paths.agentLog)
                agentProcess = process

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
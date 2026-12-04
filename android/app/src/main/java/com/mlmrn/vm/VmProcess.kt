package com.mlmrn.vm

import android.content.Context
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.util.concurrent.TimeUnit

class VmProcess(private val context: Context, private val paths: VmPaths) {

    private val proot = ProotCommand(context, paths)

    data class Result(val exitCode: Int, val output: String, val timedOut: Boolean = false)

    /**
     * Run a shell command inside the guest and wait for it to finish.
     * Output is merged (stdout+stderr) and capped to keep the bridge payload small.
     */
    fun run(command: String, timeoutMs: Long = 120_000, maxChars: Int = 200_000): Result {
        paths.ensure()
        proot.prepareRuntime()

        val builder = ProcessBuilder(proot.build(command))
        builder.directory(paths.tmp)
        builder.redirectErrorStream(true)
        // Start from a clean environment: Android's JVM vars (LD_PRELOAD,
        // CLASSPATH, ...) break fork+exec inside proot.
        builder.environment().clear()
        builder.environment().putAll(proot.environment())

        val process = builder.start()
        val output = StringBuilder()
        val truncated = booleanArrayOf(false)

        try {
            BufferedReader(InputStreamReader(process.inputStream)).use { reader ->
                var line = reader.readLine()
                while (line != null) {
                    if (output.length < maxChars) {
                        output.append(line).append('\n')
                    } else {
                        truncated[0] = true
                    }
                    line = reader.readLine()
                }
            }
        } catch (_: Throwable) {
            // Reader closed by a kill; the exit code tells the story.
        }

        val finished = process.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
        if (!finished) {
            process.destroyForcibly()
            return Result(-1, output.toString(), timedOut = true)
        }
        if (truncated[0]) output.append("\n[output truncated]")
        return Result(process.exitValue(), output.toString())
    }

    /** Start a long-running guest command, streaming its output to a log file. */
    fun startDetached(command: String, logFile: File): Process {
        paths.ensure()
        proot.prepareRuntime()
        logFile.parentFile?.mkdirs()
        if (logFile.exists()) logFile.delete()

        val builder = ProcessBuilder(proot.build(command))
        builder.directory(paths.tmp)
        builder.redirectErrorStream(true)
        builder.environment().clear()
        builder.environment().putAll(proot.environment())

        val process = builder.start()
        Thread {
            try {
                logFile.outputStream().bufferedWriter().use { writer ->
                    BufferedReader(InputStreamReader(process.inputStream)).use { reader ->
                        var line = reader.readLine()
                        while (line != null) {
                            writer.write(line)
                            writer.newLine()
                            writer.flush()
                            line = reader.readLine()
                        }
                    }
                }
            } catch (_: Throwable) {
                // Process killed; nothing more to record.
            }
        }.apply { isDaemon = true }.start()
        return process
    }

    /**
     * Start a guest command that speaks a protocol on stdout and reads stdin
     * (the ACP server). stderr is diverted to [errorLog] so it cannot corrupt
     * the protocol stream.
     */
    fun startWithPipes(command: String, errorLog: File): Process {
        paths.ensure()
        proot.prepareRuntime()
        errorLog.parentFile?.mkdirs()
        if (errorLog.exists()) errorLog.delete()

        val builder = ProcessBuilder(proot.build(command))
        builder.directory(paths.tmp)
        builder.redirectErrorStream(false)
        builder.environment().clear()
        builder.environment().putAll(proot.environment())

        val process = builder.start()
        Thread {
            try {
                errorLog.outputStream().bufferedWriter().use { writer ->
                    BufferedReader(InputStreamReader(process.errorStream)).use { reader ->
                        var line = reader.readLine()
                        while (line != null) {
                            writer.write(line)
                            writer.newLine()
                            writer.flush()
                            line = reader.readLine()
                        }
                    }
                }
            } catch (_: Throwable) {
            }
        }.apply { isDaemon = true }.start()
        return process
    }

    /**
     * Start an interactive-ish shell: stdin/stdout are pipes owned by the caller
     * (merged stderr), so the UI can keep one bash session alive. There is no
     * TTY, so full-screen TUIs are out; everything else behaves normally.
     */
    fun startShell(command: String): Process {
        paths.ensure()
        proot.prepareRuntime()
        val builder = ProcessBuilder(proot.build(command))
        builder.directory(paths.home)
        builder.redirectErrorStream(true)
        builder.environment().clear()
        builder.environment().putAll(proot.environment())
        return builder.start()
    }

    fun tailLog(logFile: File, lines: Int): String {
        if (!logFile.exists()) return ""
        val all = logFile.readLines()
        return all.takeLast(lines.coerceIn(1, 5000)).joinToString("\n")
    }
}
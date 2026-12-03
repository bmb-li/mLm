package com.mlmrn.vm

import android.system.Os
import java.io.File
import java.io.InputStream
import java.nio.charset.StandardCharsets

/**
 * Minimal ustar reader.
 *
 * The Ubuntu Base rootfs is a plain tar.gz; pulling in a tar library would add
 * a dependency and a native-unfriendly build step, so we parse the format
 * ourselves. Handles regular files, directories, symlinks, hard links, GNU long
 * names (`L`/`K`) and pax extended headers (`x`).
 */
object TarExtractor {

    private const val BLOCK = 512

    class Stats {
        var files = 0
        var dirs = 0
        var links = 0
        var swallowed = 0
        var lastPath: String = ""
    }

    fun extract(input: InputStream, dest: File, onEntry: ((Stats) -> Unit)? = null): Stats {
        val stats = Stats()
        val header = ByteArray(BLOCK)
        var longName: String? = null
        var longLink: String? = null
        var paxPath: String? = null
        var paxLink: String? = null
        val deferredLinks = mutableListOf<Pair<File, String>>()

        while (true) {
            if (!readFully(input, header)) break
            if (header.all { it.toInt() == 0 }) break

            val rawName = readString(header, 0, 100)
            val mode = readOctal(header, 100, 8)
            val size = readOctal(header, 124, 12).toLong()
            val type = header[156].toInt().toChar()
            val rawLink = readString(header, 157, 100)
            val prefix = readString(header, 345, 155)

            var entryName = if (prefix.isNotEmpty()) "$prefix/$rawName" else rawName
            var entryLink = rawLink
            if (longName != null) { entryName = longName; longName = null }
            if (longLink != null) { entryLink = longLink; longLink = null }

            val isPax = type == 'x' || type == 'g'
            val data = if (isPax || type == 'L' || type == 'K') readBlock(input, size) else null

            if (type == 'x' || type == 'g') {
                data?.let { bytes ->
                    val records = parsePax(bytes)
                    records["path"]?.let { paxPath = it }
                    records["linkpath"]?.let { paxLink = it }
                }
                continue
            }
            if (type == 'L') {
                longName = data?.toString(StandardCharsets.UTF_8)?.trimEnd('\u0000')
                continue
            }
            if (type == 'K') {
                longLink = data?.toString(StandardCharsets.UTF_8)?.trimEnd('\u0000')
                continue
            }
            if (paxPath != null) { entryName = paxPath!!; paxPath = null }
            if (paxLink != null) { entryLink = paxLink!!; paxLink = null }

            val safeName = entryName.removePrefix("./").trimStart('/')
            if (safeName.isEmpty()) {
                if (size > 0) skipFully(input, size)
                continue
            }

            val target = File(dest, safeName)
            // Never let a crafted archive escape the destination.
            if (!target.canonicalPath.startsWith(dest.canonicalPath)) {
                stats.swallowed++
                if (size > 0) skipFully(input, size)
                continue
            }

            when (type) {
                '5' -> {
                    target.mkdirs()
                    stats.dirs++
                }
                '2' -> {
                    target.parentFile?.mkdirs()
                    if (target.exists()) target.delete()
                    if (createSymlink(entryLink, target)) stats.links++
                }
                '1' -> {
                    deferredLinks.add(target to entryLink)
                    stats.links++
                }
                else -> {
                    target.parentFile?.mkdirs()
                    writeFile(input, target, size)
                    applyMode(target, mode)
                    stats.files++
                }
            }

            if (size > 0 && (type == '5' || type == '2' || type == '1')) skipFully(input, size)
            stats.lastPath = safeName
            onEntry?.invoke(stats)
        }

        // Hard links are resolved once every regular file exists.
        for ((linkFile, linkTarget) in deferredLinks) {
            val source = File(dest, linkTarget.removePrefix("./").trimStart('/'))
            if (!source.exists()) continue
            try {
                linkFile.parentFile?.mkdirs()
                if (linkFile.exists()) linkFile.delete()
                Os.link(source.absolutePath, linkFile.absolutePath)
            } catch (_: Throwable) {
                // Fall back to a copy so the tree stays usable.
                try { source.copyTo(linkFile, overwrite = true) } catch (_: Throwable) {}
            }
        }
        return stats
    }

    private fun createSymlink(linkTarget: String, file: File): Boolean {
        return try {
            Os.symlink(linkTarget, file.absolutePath)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun applyMode(file: File, mode: Int) {
        val executable = (mode and 0b001_001_001) != 0 || (mode and 0x1C0) != 0
        if (executable) {
            file.setReadable(true, false)
            file.setWritable(true, false)
            file.setExecutable(true, false)
        }
    }

    private fun writeFile(input: InputStream, target: File, size: Long) {
        if (size == 0L) {
            target.writeBytes(ByteArray(0))
            return
        }
        target.outputStream().use { out ->
            var remaining = size
            val buffer = ByteArray(64 * 1024)
            while (remaining > 0) {
                val read = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                if (read <= 0) break
                out.write(buffer, 0, read)
                remaining -= read
            }
        }
        val padded = (size % BLOCK)
        if (padded != 0L) skipFully(input, BLOCK - padded)
    }

    private fun readBlock(input: InputStream, size: Long): ByteArray {
        if (size <= 0 || size > 8L * 1024 * 1024) {
            skipFully(input, size)
            return ByteArray(0)
        }
        val data = ByteArray(size.toInt())
        readFully(input, data)
        val padded = (size % BLOCK)
        if (padded != 0L) skipFully(input, BLOCK - padded)
        return data
    }

    private fun parsePax(data: ByteArray): Map<String, String> {
        val result = mutableMapOf<String, String>()
        var index = 0
        while (index < data.size) {
            var space = index
            while (space < data.size && data[space] != ' '.code.toByte()) space++
            if (space >= data.size) break
            val length = String(data, index, space - index, StandardCharsets.US_ASCII).toIntOrNull() ?: break
            if (length <= 0 || index + length > data.size) break
            val record = String(data, space + 1, index + length - space - 2, StandardCharsets.UTF_8)
            val eq = record.indexOf('=')
            if (eq > 0) result[record.substring(0, eq)] = record.substring(eq + 1)
            index += length
        }
        return result
    }

    private fun readFully(input: InputStream, target: ByteArray): Boolean {
        var offset = 0
        while (offset < target.size) {
            val read = input.read(target, offset, target.size - offset)
            if (read < 0) return false
            offset += read
        }
        return true
    }

    private fun skipFully(input: InputStream, amount: Long) {
        var remaining = amount
        while (remaining > 0) {
            val skipped = input.skip(remaining)
            if (skipped <= 0) {
                if (input.read() < 0) return
                remaining -= 1
            } else {
                remaining -= skipped
            }
        }
    }

    private fun readString(buffer: ByteArray, offset: Int, length: Int): String {
        var end = offset
        val limit = minOf(offset + length, buffer.size)
        while (end < limit && buffer[end].toInt() != 0) end++
        return String(buffer, offset, end - offset, StandardCharsets.UTF_8)
    }

    private fun readOctal(buffer: ByteArray, offset: Int, length: Int): Int {
        var value = 0
        var seen = false
        for (i in offset until minOf(offset + length, buffer.size)) {
            val c = buffer[i].toInt() and 0xFF
            if (c == 0 || c == ' '.code) {
                if (seen) break else continue
            }
            if (c < '0'.code || c > '7'.code) {
                // GNU base-256 encoding: only used for huge sizes, which the
                // rootfs never contains.
                break
            }
            seen = true
            value = value * 8 + (c - '0'.code)
        }
        return value
    }
}

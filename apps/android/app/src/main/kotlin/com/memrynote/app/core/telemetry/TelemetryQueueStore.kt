package com.memrynote.app.core.telemetry

import androidx.core.util.AtomicFile
import com.memrynote.app.core.Log
import com.memrynote.app.seams.StoragePaths
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

interface TelemetryQueueStorage {
    fun load(): List<TelemetryEvent>

    fun save(events: List<TelemetryEvent>)

    fun append(newEvents: List<TelemetryEvent>, snapshot: () -> List<TelemetryEvent>): Boolean {
        save(snapshot())
        return false
    }

    fun hasUncompactedDelta(): Boolean = false

    fun hasPersistedFiles(): Boolean = false
}

class TelemetryQueueStore(private val file: File, private val log: Log = Log.storage) : TelemetryQueueStorage {
    private class DeltaLoad(val events: List<TelemetryEvent>, val needsRepair: Boolean)

    private val deltaFile = File(file.parentFile, "${file.name}$DELTA_SUFFIX")
    private var deltaCount = 0
    private var deltaCleanlyTerminated = false

    override fun hasUncompactedDelta(): Boolean = deltaFile.exists()

    override fun hasPersistedFiles(): Boolean = file.exists() || deltaFile.exists()

    override fun load(): List<TelemetryEvent> {
        val baseEvents = loadBase() ?: return emptyList()
        val delta = loadDelta()
        val merged =
            if (delta.events.isEmpty()) {
                baseEvents
            } else {
                val map = LinkedHashMap<String, TelemetryEvent>(baseEvents.size + delta.events.size)
                for (event in baseEvents) {
                    map[event.id] = event
                }
                for (event in delta.events) {
                    map[event.id] = event
                }
                map.values.toList()
            }
        if (delta.needsRepair) {
            save(merged)
        } else {
            deltaCount = delta.events.size
            deltaCleanlyTerminated = delta.events.isNotEmpty()
        }
        return merged
    }

    override fun append(newEvents: List<TelemetryEvent>, snapshot: () -> List<TelemetryEvent>): Boolean {
        if (newEvents.isEmpty()) return deltaFile.exists()
        if (deltaCount + newEvents.size >= COMPACT_THRESHOLD) {
            save(snapshot())
        } else if (ensureParentDir()) {
            writeDeltaLines(newEvents)
        }
        return deltaFile.exists()
    }

    private fun writeDeltaLines(newEvents: List<TelemetryEvent>) {
        try {
            val prefixNewline =
                !deltaCleanlyTerminated &&
                    deltaFile.exists() &&
                    deltaFile.length() > 0L &&
                    RandomAccessFile(deltaFile, "r").use { raf ->
                        raf.seek(raf.length() - 1L)
                        raf.read() != NEWLINE_BYTE
                    }
            val encoded =
                buildString {
                    if (prefixNewline) append('\n')
                    for (event in newEvents) {
                        append(TelemetryJson.encodeToString(event))
                        append('\n')
                    }
                }.toByteArray(Charsets.UTF_8)
            FileOutputStream(deltaFile, true).use { out ->
                out.write(encoded)
            }
            deltaCount += newEvents.size
            deltaCleanlyTerminated = true
        } catch (_: IOException) {
            deltaCleanlyTerminated = false
            log.notice("telemetry queue not saved")
        } catch (_: SerializationException) {
            log.notice("telemetry queue not saved")
        }
    }

    override fun save(events: List<TelemetryEvent>) {
        if (events.isEmpty()) {
            deleteQueueFiles()
            return
        }
        if (!ensureParentDir()) return
        val atomicFile = AtomicFile(file)
        var stream: FileOutputStream? = null
        try {
            val payload = TelemetryJson.encodeToString(events).toByteArray(Charsets.UTF_8)
            stream = atomicFile.startWrite()
            stream.write(payload)
            atomicFile.finishWrite(stream)
            if (deltaFile.exists()) {
                deltaFile.delete()
            }
            deltaCount = 0
            deltaCleanlyTerminated = false
        } catch (_: IOException) {
            if (stream != null) {
                atomicFile.failWrite(stream)
            }
            log.notice("telemetry queue not saved")
        } catch (_: SerializationException) {
            if (stream != null) {
                atomicFile.failWrite(stream)
            }
            log.notice("telemetry queue not saved")
        }
    }

    private fun loadBase(): List<TelemetryEvent>? {
        if (!file.exists()) return emptyList()
        return try {
            val raw = AtomicFile(file).readFully().toString(Charsets.UTF_8)
            TelemetryJson.decodeFromString<List<TelemetryEvent>>(raw)
        } catch (_: SerializationException) {
            log.notice("telemetry queue unreadable, dropped")
            deleteQueueFiles()
            null
        } catch (_: IllegalArgumentException) {
            log.notice("telemetry queue unreadable, dropped")
            deleteQueueFiles()
            null
        } catch (_: IOException) {
            log.notice("telemetry queue unreadable, dropped")
            deleteQueueFiles()
            null
        }
    }

    private fun loadDelta(): DeltaLoad {
        if (!deltaFile.exists()) return DeltaLoad(emptyList(), needsRepair = false)
        return try {
            val bytes = deltaFile.readBytes()
            val endsWithNewline = bytes.isNotEmpty() && bytes[bytes.lastIndex] == NEWLINE_BYTE.toByte()
            val out = ArrayList<TelemetryEvent>()
            var hadInvalidLine = false
            for (line in bytes.toString(Charsets.UTF_8).lineSequence()) {
                if (line.isBlank()) continue
                val decoded =
                    try {
                        TelemetryJson.decodeFromString<TelemetryEvent>(line)
                    } catch (_: SerializationException) {
                        null
                    } catch (_: IllegalArgumentException) {
                        null
                    }
                if (decoded != null) {
                    out.add(decoded)
                } else {
                    hadInvalidLine = true
                }
            }
            DeltaLoad(out, needsRepair = bytes.isEmpty() || !endsWithNewline || hadInvalidLine)
        } catch (_: IOException) {
            log.notice("telemetry queue unreadable, dropped")
            deltaFile.delete()
            DeltaLoad(emptyList(), needsRepair = false)
        }
    }

    private fun ensureParentDir(): Boolean {
        val parent = file.parentFile
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            log.notice("telemetry queue not saved")
            return false
        }
        return true
    }

    private fun deleteQueueFiles() {
        AtomicFile(file).delete()
        if (deltaFile.exists()) {
            deltaFile.delete()
        }
        deltaCount = 0
        deltaCleanlyTerminated = false
    }

    companion object {
        private const val QUEUE_FILE = "telemetry-queue.json"
        private const val DELTA_SUFFIX = ".ndjson"
        private const val NEWLINE_BYTE = '\n'.code
        internal const val COMPACT_THRESHOLD = 500

        fun inPaths(paths: StoragePaths): TelemetryQueueStore = TelemetryQueueStore(File(paths.telemetry, QUEUE_FILE))
    }
}

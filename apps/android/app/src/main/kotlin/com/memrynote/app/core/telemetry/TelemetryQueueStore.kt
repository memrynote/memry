package com.memrynote.app.core.telemetry

import androidx.core.util.AtomicFile
import com.memrynote.app.core.Log
import java.io.File
import java.io.IOException
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString

interface TelemetryQueueStorage {
    fun load(): List<TelemetryEvent>

    fun save(events: List<TelemetryEvent>)
}

class TelemetryQueueStore(private val file: File, private val log: Log = Log.storage) : TelemetryQueueStorage {
    override fun load(): List<TelemetryEvent> {
        if (!file.exists()) return emptyList()
        return try {
            val raw = AtomicFile(file).readFully().toString(Charsets.UTF_8)
            TelemetryJson.decodeFromString<List<TelemetryEvent>>(raw)
        } catch (_: SerializationException) {
            dropUnreadable()
        } catch (_: IllegalArgumentException) {
            dropUnreadable()
        } catch (_: IOException) {
            dropUnreadable()
        }
    }

    override fun save(events: List<TelemetryEvent>) {
        val parent = file.parentFile
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            log.notice("telemetry queue not saved")
            return
        }
        val atomicFile = AtomicFile(file)
        var stream: java.io.FileOutputStream? = null
        try {
            val payload = TelemetryJson.encodeToString(events).toByteArray(Charsets.UTF_8)
            stream = atomicFile.startWrite()
            stream.write(payload)
            atomicFile.finishWrite(stream)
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

    private fun dropUnreadable(): List<TelemetryEvent> {
        log.notice("telemetry queue unreadable, dropped")
        file.delete()
        return emptyList()
    }

    companion object {
        private const val TELEMETRY_DIR = "telemetry"
        private const val QUEUE_FILE = "telemetry-queue.json"

        fun inNoBackup(noBackupFilesDir: File): TelemetryQueueStore =
            TelemetryQueueStore(File(File(noBackupFilesDir, TELEMETRY_DIR), QUEUE_FILE))
    }
}

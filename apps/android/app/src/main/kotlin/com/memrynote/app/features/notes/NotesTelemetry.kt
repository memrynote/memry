package com.memrynote.app.features.notes

import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface

class NotesTelemetry(
    private val telemetry: Telemetry?,
    private val nowMs: () -> Long = { System.currentTimeMillis() }
) {
    private val lock = Any()
    private val lastEmitted = HashMap<String, Long>()

    fun shouldEmit(key: String, now: Long = nowMs()): Boolean = synchronized(lock) {
        val previous = lastEmitted[key]
        if (previous != null && now - previous < WINDOW_MS) {
            return@synchronized false
        }
        lastEmitted[key] = now
        if (lastEmitted.size > MAX_KEYS) {
            val iter = lastEmitted.entries.iterator()
            while (iter.hasNext()) {
                val entry = iter.next()
                if (now - entry.value >= WINDOW_MS) {
                    iter.remove()
                }
            }
            if (lastEmitted.size > MAX_KEYS) {
                lastEmitted.clear()
                lastEmitted[key] = now
            }
        }
        true
    }

    fun noteUpdated(noteId: String) {
        if (!shouldEmit("note_updated:$noteId")) return
        telemetry?.track(
            name = TelemetryEventName.NOTE_UPDATED,
            surface = TelemetrySurface.NOTES,
            action = "updated",
            objectType = "note",
            result = TelemetryResult.SUCCESS
        )
    }

    fun journalUpdated(date: String) {
        if (!shouldEmit("journal_updated:$date")) return
        telemetry?.track(
            name = TelemetryEventName.JOURNAL_UPDATED,
            surface = TelemetrySurface.JOURNAL,
            action = "updated",
            objectType = "journal",
            result = TelemetryResult.SUCCESS
        )
    }

    fun noteOpened() {
        telemetry?.track(
            name = TelemetryEventName.NOTE_OPENED,
            surface = TelemetrySurface.NOTES,
            action = "opened",
            objectType = "note",
            result = TelemetryResult.SUCCESS
        )
    }

    fun noteCreated() {
        telemetry?.track(
            name = TelemetryEventName.NOTE_CREATED,
            surface = TelemetrySurface.NOTES,
            action = "created",
            objectType = "note",
            result = TelemetryResult.SUCCESS
        )
    }

    fun noteDeleted() {
        telemetry?.track(
            name = TelemetryEventName.NOTE_DELETED,
            surface = TelemetrySurface.NOTES,
            action = "deleted",
            objectType = "note",
            result = TelemetryResult.SUCCESS
        )
    }

    companion object {
        const val WINDOW_MS: Long = 5L * 60L * 1000L
        const val MAX_KEYS: Int = 1000
    }
}

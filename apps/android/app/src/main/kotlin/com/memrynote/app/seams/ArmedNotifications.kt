package com.memrynote.app.seams

import com.memrynote.app.core.Log
import java.io.File
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

@Serializable
enum class NotificationChannelId(val id: String) {
    @SerialName("reminders")
    REMINDERS("reminders"),

    @SerialName("inbox")
    INBOX("inbox")
}

@Serializable
enum class NotificationCategory {
    @SerialName("none")
    NONE,

    @SerialName("reminder")
    REMINDER,

    @SerialName("calendar_alert")
    CALENDAR_ALERT
}

@Serializable
sealed interface NotificationTap {
    val vaultId: String?

    @Serializable
    @SerialName("reminder")
    data class Reminder(
        val reminderId: String,
        val targetType: String,
        val targetId: String,
        override val vaultId: String? = null
    ) : NotificationTap

    @Serializable
    @SerialName("calendar_alert")
    data class CalendarAlert(
        val alertId: String,
        val eventId: String,
        val dayKey: String,
        override val vaultId: String? = null,
        val endAtMs: Long? = null
    ) : NotificationTap {
        val routeEventId: String
            get() = if (alertId.startsWith(EXTERNAL_EVENT_PREFIX)) "$EXTERNAL_EVENT_PREFIX$eventId" else eventId

        companion object {
            const val EXTERNAL_EVENT_PREFIX = "external_event:"
        }
    }

    @Serializable
    @SerialName("inbox")
    data class Inbox(override val vaultId: String? = null) : NotificationTap
}

@Serializable
data class ArmedNotification(
    val identifier: String,
    val channel: NotificationChannelId,
    val title: String,
    val body: String,
    val fireAtMs: Long,
    val tap: NotificationTap,
    val category: NotificationCategory = NotificationCategory.NONE,
    val localTime: String? = null
)

@Serializable
private data class ArmedLedgerEnvelope(
    val version: Int = ArmedNotifications.CURRENT_VERSION,
    val items: List<ArmedNotification> = emptyList()
)

class ArmedNotifications(
    private val file: File,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.storage
) {
    private val mutex = Mutex()

    suspend fun read(): List<ArmedNotification> = mutex.withLock {
        withContext(ioDispatcher) { readLocked() }
    }

    suspend fun write(items: List<ArmedNotification>) = mutex.withLock {
        withContext(ioDispatcher) { writeLocked(items) }
    }

    suspend fun upsert(entries: List<ArmedNotification>) {
        if (entries.isEmpty()) return
        mutex.withLock {
            withContext(ioDispatcher) {
                val merged = LinkedHashMap<String, ArmedNotification>()
                for (existing in readLocked()) {
                    merged[existing.identifier] = existing
                }
                for (entry in entries) {
                    merged[entry.identifier] = entry
                }
                writeLocked(merged.values.toList())
            }
        }
    }

    suspend fun remove(identifiers: Collection<String>) {
        if (identifiers.isEmpty()) return
        val drop = identifiers.toSet()
        mutex.withLock {
            withContext(ioDispatcher) {
                val current = readLocked()
                val kept = current.filterNot { it.identifier in drop }
                if (kept.size != current.size) {
                    writeLocked(kept)
                }
            }
        }
    }

    private fun readLocked(): List<ArmedNotification> {
        if (!file.exists()) return emptyList()
        return try {
            val raw = file.readText(Charsets.UTF_8)
            val envelope = NotificationJson.decodeFromString<ArmedLedgerEnvelope>(raw)
            if (envelope.version != CURRENT_VERSION) {
                log.notice("armed notification ledger version unsupported")
                writeLocked(emptyList())
                emptyList()
            } else {
                envelope.items
            }
        } catch (_: SerializationException) {
            log.notice("armed notification ledger unreadable")
            writeLocked(emptyList())
            emptyList()
        } catch (_: IllegalArgumentException) {
            log.notice("armed notification ledger unreadable")
            writeLocked(emptyList())
            emptyList()
        } catch (_: IOException) {
            log.notice("armed notification ledger could not be read")
            emptyList()
        }
    }

    private fun writeLocked(items: List<ArmedNotification>) {
        val parent = file.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val payload = NotificationJson.encodeToString(ArmedLedgerEnvelope(version = CURRENT_VERSION, items = items))
        val tmp = File(parent ?: file.absoluteFile.parentFile, "${file.name}.tmp")
        try {
            tmp.writeText(payload, Charsets.UTF_8)
            try {
                Files.move(
                    tmp.toPath(),
                    file.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } catch (_: IOException) {
            tmp.delete()
            log.error("armed notification ledger could not be saved")
        }
    }

    companion object {
        const val CURRENT_VERSION = 1

        val NotificationJson: Json =
            Json {
                ignoreUnknownKeys = true
                encodeDefaults = true
            }

        fun encodeNotification(notification: ArmedNotification): String = NotificationJson.encodeToString(notification)

        fun decodeNotification(raw: String?): ArmedNotification? {
            if (raw.isNullOrEmpty()) return null
            return try {
                NotificationJson.decodeFromString<ArmedNotification>(raw)
            } catch (_: SerializationException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
        }

        fun encodeTap(tap: NotificationTap): String = NotificationJson.encodeToString(tap)

        fun decodeTap(raw: String?): NotificationTap? {
            if (raw.isNullOrEmpty()) return null
            return try {
                NotificationJson.decodeFromString<NotificationTap>(raw)
            } catch (_: SerializationException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
        }
    }
}

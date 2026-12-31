package com.memrynote.app.features.reminders

import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.ArmedNotifications
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationTap
import java.io.File
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Clock
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

@Serializable
data class PendingNotificationAction(val action: String, val tap: NotificationTap.Reminder, val createdAtMs: Long)

@Serializable
private data class PendingActionsEnvelope(
    val version: Int = PendingNotificationActions.CURRENT_VERSION,
    val items: List<PendingNotificationAction> = emptyList()
)

class PendingNotificationActions(
    private val file: File,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: Log = Log.storage
) {
    private val mutex = Mutex()

    suspend fun enqueue(item: PendingNotificationAction) {
        mutex.withLock {
            withContext(ioDispatcher) {
                val updated = readLocked().filterNot {
                    it.tap.reminderId == item.tap.reminderId && it.tap.vaultId == item.tap.vaultId
                } + item
                writeLocked(updated)
            }
        }
    }

    suspend fun acknowledge(item: PendingNotificationAction) = mutex.withLock {
        withContext(ioDispatcher) { writeLocked(readLocked() - item) }
    }

    suspend fun readAll(): List<PendingNotificationAction> = mutex.withLock {
        withContext(ioDispatcher) { readLocked() }
    }

    private fun readLocked(): List<PendingNotificationAction> {
        if (!file.exists()) return emptyList()
        return try {
            val raw = file.readText(Charsets.UTF_8)
            val envelope = ArmedNotifications.NotificationJson.decodeFromString<PendingActionsEnvelope>(raw)
            if (envelope.version != CURRENT_VERSION) {
                writeLocked(emptyList())
                emptyList()
            } else {
                envelope.items
            }
        } catch (_: SerializationException) {
            writeLocked(emptyList())
            emptyList()
        } catch (_: IllegalArgumentException) {
            writeLocked(emptyList())
            emptyList()
        } catch (_: IOException) {
            log.notice("pending notification actions could not be read")
            emptyList()
        }
    }

    private fun writeLocked(items: List<PendingNotificationAction>) {
        val parent = file.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val payload = ArmedNotifications.NotificationJson.encodeToString(
            PendingActionsEnvelope(version = CURRENT_VERSION, items = items)
        )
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
            log.error("pending notification actions could not be saved")
        }
    }

    companion object {
        const val CURRENT_VERSION = 1
    }
}

enum class ColdActionOutcome {
    APPLIED,
    DEFERRED
}

interface ColdVaultActionExecutor {
    suspend fun lastVaultId(): String?

    suspend fun applyReminderAction(item: PendingNotificationAction): ColdActionOutcome
}

class CoreColdVaultActionExecutor(private val app: AppGraph, private val log: Log = Log.app) : ColdVaultActionExecutor {
    override suspend fun lastVaultId(): String? {
        app.prefs.loaded.await()
        app.launchSnapshot.reload()
        return app.launchSnapshot.lastVault
    }

    @Suppress("TooGenericExceptionCaught")
    override suspend fun applyReminderAction(item: PendingNotificationAction): ColdActionOutcome {
        val (action, tap) = item
        val vaultId = tap.vaultId ?: return ColdActionOutcome.APPLIED
        var outcome = ColdActionOutcome.DEFERRED
        try {
            app.withBackgroundVault(vaultId) { graph ->
                val store = graph.reminderActionStore ?: return@withBackgroundVault
                val changed = NotificationResponseRouter.applyReminderAction(
                    action,
                    tap,
                    store,
                    app.notificationCenter,
                    Instant.ofEpochMilli(item.createdAtMs)
                ) ?: return@withBackgroundVault
                outcome = ColdActionOutcome.APPLIED
                if (changed) graph.reminderScheduler.refill()
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val mapped = app.errorMapping.userFacing(error)
            log.notice("cold notification action deferred", LogDetail.Code(mapped.code))
        }
        return outcome
    }
}

class ColdNotificationActions(
    private val center: LocalNotificationCenter,
    private val access: NotificationAccessChecking,
    private val pending: PendingNotificationActions,
    private val coldExecutor: ColdVaultActionExecutor,
    private val clock: Clock = Clock.systemDefaultZone()
) {
    private val mutex = Mutex()

    suspend fun handle(
        action: String,
        tap: NotificationTap,
        sourceNotification: ArmedNotification?,
        openVault: () -> VaultGraph?
    ) {
        if (tap is NotificationTap.Reminder) {
            if (matchesVault(tap, openVault())) handleReminder(action, tap)
            return
        }
        mutex.withLock {
            val live = openVault()
            if (!matchesVault(tap, live)) return
            if (live != null) {
                NotificationResponseRouter.handleAction(
                    action = action,
                    tap = tap,
                    store = live.reminderActionStore,
                    scheduler = live.reminderScheduler,
                    center = center
                )
            } else if (tap is NotificationTap.CalendarAlert) {
                handleColdCalendar(action, tap, sourceNotification)
            }
        }
    }

    suspend fun drainPendingForVault(vaultId: String, store: ReminderActionStore?, scheduler: ReminderScheduler?) {
        if (store == null) return
        mutex.withLock {
            val queued = pending.readAll().filter { it.tap.vaultId == vaultId }
            var mutated = false
            for (item in queued) {
                val changed = NotificationResponseRouter.applyReminderAction(
                    item.action,
                    item.tap,
                    store,
                    center,
                    Instant.ofEpochMilli(item.createdAtMs)
                ) ?: continue
                pending.acknowledge(item)
                if (changed) mutated = true
            }
            if (mutated) {
                scheduler?.refill()
            }
        }
    }

    private suspend fun matchesVault(tap: NotificationTap, live: VaultGraph?): Boolean =
        tap.vaultId == null || tap.vaultId == (live?.vaultId ?: coldExecutor.lastVaultId())

    private suspend fun handleReminder(action: String, tap: NotificationTap.Reminder) {
        if (tap.reminderId == ReminderScheduler.TEST_REMINDER_ID || tap.reminderId.isEmpty()) return
        val item = PendingNotificationAction(action, tap, clock.millis())
        pending.enqueue(item)
        mutex.withLock {
            // A drain may have acknowledged this action while the receiver waited for replay.
            if (item !in pending.readAll()) return
            val ids = ReminderNotificationIds.allReminderIdentifiers(tap.reminderId)
            center.cancel(ids)
            center.removeDelivered(ids)
            if (coldExecutor.applyReminderAction(item) == ColdActionOutcome.APPLIED) pending.acknowledge(item)
        }
    }

    private suspend fun handleColdCalendar(
        action: String,
        tap: NotificationTap.CalendarAlert,
        source: ArmedNotification?
    ) {
        if (action == AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR) {
            NotificationResponseRouter.snoozeCalendarCold(tap, source, center, access, clock.millis())
        } else {
            val ids = ReminderNotificationIds.allCalendarIdentifiers(tap.alertId)
            center.cancel(ids)
            center.removeDelivered(ids)
        }
    }
}

package com.memrynote.app.features.reminders

import android.text.format.DateFormat
import com.memrynote.app.app.AppGraph
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.features.settings.AppFeature
import com.memrynote.app.features.vaults.CoreVaultOpener
import com.memrynote.app.features.vaults.VaultOpening
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.ArmedNotifications
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationTap
import com.memrynote.core.Tasks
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

    suspend fun takeForVault(vaultId: String): List<PendingNotificationAction> = mutex.withLock {
        withContext(ioDispatcher) {
            val current = readLocked()
            val matched = current.filter { it.tap.vaultId == vaultId }
            if (matched.isNotEmpty()) {
                writeLocked(current.filterNot { it.tap.vaultId == vaultId })
            }
            matched
        }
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
    suspend fun applyReminderAction(action: String, tap: NotificationTap.Reminder): ColdActionOutcome
}

private class CoreVaultReminderActionStore(
    override val vaultId: String,
    private val tasks: Tasks,
    private val executor: CoreExecutor,
    private val clock: Clock
) : ReminderActionStore {
    override fun now(): Instant = clock.instant()

    override suspend fun isReminderActionable(reminderId: String): Boolean {
        val due = executor.run { tasks.dueReminders(null) }
        return due.any { it.reminder.id == reminderId && it.targetExists && !it.targetCompleted }
    }

    override suspend fun dismissReminder(reminderId: String): Boolean {
        executor.run { tasks.dismissReminder(reminderId) }
        return true
    }

    override suspend fun snoozeReminder(reminderId: String, untilIso: String): Boolean {
        executor.run { tasks.snoozeReminder(reminderId, untilIso) }
        return true
    }
}

class CoreColdVaultActionExecutor(
    private val app: AppGraph,
    private val opener: VaultOpening = CoreVaultOpener(files = app.vaultFiles, executor = app.executor),
    private val clock: Clock = Clock.systemDefaultZone(),
    private val log: Log = Log.app
) : ColdVaultActionExecutor {
    @Suppress("TooGenericExceptionCaught")
    override suspend fun applyReminderAction(action: String, tap: NotificationTap.Reminder): ColdActionOutcome {
        val vaultId = tap.vaultId ?: return ColdActionOutcome.APPLIED
        return try {
            app.runtimeHost.await()
            app.prefs.loaded.await()
            app.localSettings.reload()
            val liveVault = app.openVault.value
            if (liveVault != null) {
                NotificationResponseRouter.handleAction(
                    action = action,
                    tap = tap,
                    store = liveVault.reminderActionStore,
                    scheduler = liveVault.reminderScheduler,
                    center = app.notificationCenter
                )
                ColdActionOutcome.APPLIED
            } else if (!opener.hasLocalData(vaultId)) {
                ColdActionOutcome.APPLIED
            } else {
                applyInHeadlessVault(vaultId, action, tap)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = app.errorMapping.userFacing(error)
            log.notice("cold notification action deferred", LogDetail.Code(mapped.code))
            ColdActionOutcome.DEFERRED
        }
    }

    private suspend fun applyInHeadlessVault(
        vaultId: String,
        action: String,
        tap: NotificationTap.Reminder
    ): ColdActionOutcome {
        val opened = opener.open(vaultId)
        opened.vault.use { vault ->
            val tasks = app.executor.run { vault.tasks(app.secureStore) }
            tasks.use { handle ->
                val actionStore = CoreVaultReminderActionStore(vaultId, handle, app.executor, clock)
                val mutated =
                    NotificationResponseRouter.applyReminderAction(
                        action = action,
                        tap = tap,
                        store = actionStore,
                        center = app.notificationCenter
                    )
                if (mutated) {
                    val settingsSource =
                        CoreReminderSettingsSource(
                            vault = vault,
                            store = app.secureStore,
                            executor = app.executor,
                            mapping = { app.errorMapping }
                        )
                    val scheduler =
                        ReminderScheduler(
                            due = { app.executor.run { handle.dueReminders(null) } },
                            center = app.notificationCenter,
                            access = app.notificationAccess,
                            tasksOn = { app.localSettings.isOn(AppFeature.TASKS) },
                            clock = clock,
                            scope = app.scope,
                            vaultId = vaultId,
                            settings = settingsSource,
                            strings = AndroidReminderNotificationStrings(app.appContext),
                            is24HourProvider = { DateFormat.is24HourFormat(app.appContext) }
                        )
                    scheduler.refill()
                }
            }
        }
        return ColdActionOutcome.APPLIED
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
        mutex.withLock {
            val live = openVault()
            if (live != null) {
                NotificationResponseRouter.handleAction(
                    action = action,
                    tap = tap,
                    store = live.reminderActionStore,
                    scheduler = live.reminderScheduler,
                    center = center
                )
            } else {
                handleColdLocked(action, tap, sourceNotification)
            }
        }
    }

    suspend fun drainPendingForVault(vaultId: String, store: ReminderActionStore?, scheduler: ReminderScheduler?) {
        if (store == null) return
        mutex.withLock {
            val queued = pending.takeForVault(vaultId)
            var mutated = false
            for (item in queued) {
                if (NotificationResponseRouter.applyReminderAction(item.action, item.tap, store, center)) {
                    mutated = true
                }
            }
            if (mutated) {
                scheduler?.refill()
            }
        }
    }

    private suspend fun handleColdLocked(action: String, tap: NotificationTap, sourceNotification: ArmedNotification?) {
        when (tap) {
            is NotificationTap.Reminder -> {
                if (tap.reminderId == ReminderScheduler.TEST_REMINDER_ID || tap.reminderId.isEmpty()) return
                val ids = ReminderNotificationIds.allReminderIdentifiers(tap.reminderId)
                center.cancel(ids)
                center.removeDelivered(ids)
                val outcome = coldExecutor.applyReminderAction(action, tap)
                if (outcome == ColdActionOutcome.DEFERRED) {
                    pending.enqueue(PendingNotificationAction(action, tap, clock.millis()))
                }
            }

            is NotificationTap.CalendarAlert -> {
                if (action == AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR) {
                    NotificationResponseRouter.snoozeCalendarCold(
                        tap = tap,
                        source = sourceNotification,
                        center = center,
                        access = access,
                        nowMs = clock.millis()
                    )
                } else {
                    val ids = ReminderNotificationIds.allCalendarIdentifiers(tap.alertId)
                    center.cancel(ids)
                    center.removeDelivered(ids)
                }
            }

            is NotificationTap.Inbox -> Unit
        }
    }
}

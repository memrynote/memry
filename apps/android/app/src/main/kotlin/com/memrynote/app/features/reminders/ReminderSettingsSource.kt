package com.memrynote.app.features.reminders

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.PrivateLocalDevice
import com.memrynote.core.ReminderNotificationSettings
import com.memrynote.core.SecureStore
import com.memrynote.core.UpcomingCalendarAlert
import com.memrynote.core.Vault
import kotlinx.coroutines.CancellationException

interface ReminderSettingsSource {
    suspend fun reminderNotifications(): ReminderNotificationSettings?
}

interface CalendarAlertSource {
    val vaultId: String

    fun isEnabled(): Boolean

    suspend fun activeAlerts(nowMs: Long, horizonMs: Long): List<UpcomingCalendarAlert>?
}

class CoreReminderSettingsSource(
    private val vault: Vault,
    private val store: SecureStore,
    private val executor: CoreExecutor,
    private val mapping: () -> ErrorMapping,
    private val log: Log = Log.core,
    private val privateDevice: PrivateLocalDevice? = null
) : ReminderSettingsSource {
    @Suppress("TooGenericExceptionCaught")
    override suspend fun reminderNotifications(): ReminderNotificationSettings? = try {
        executor.run {
            val settings = privateDevice?.settings(vault) ?: vault.settings(store)
            try {
                settings.reminderNotifications()
            } finally {
                settings.close()
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        log.error("reminder notification settings could not be read", LogDetail.Code(mapped.code))
        null
    }
}

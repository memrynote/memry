package com.memrynote.app.features.reminders

import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import com.memrynote.core.DueReminderItem
import com.memrynote.core.ReminderNotificationSettings
import com.memrynote.core.UpcomingCalendarAlert
import java.time.Clock
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

@Suppress("LongParameterList", "TooManyFunctions")
class ReminderScheduler(
    private val due: suspend () -> List<DueReminderItem>?,
    private val center: LocalNotificationCenter,
    private val access: NotificationAccessChecking,
    private val tasksOn: () -> Boolean,
    private val clock: Clock,
    private val scope: CoroutineScope,
    private val vaultId: String? = null,
    private val settings: ReminderSettingsSource? = null,
    private val strings: ReminderNotificationStrings = EnglishReminderNotificationStrings,
    private val localeProvider: () -> Locale = { Locale.getDefault() },
    private val zoneProvider: () -> ZoneId = { ZoneId.systemDefault() },
    private val is24HourProvider: () -> Boolean = { false },
    private val log: Log = Log.app
) {
    private val operations = Mutex()
    private val refillLock = Any()
    private var pendingRefill: Job? = null

    @Volatile
    private var calendarSource: CalendarAlertSource? = null

    private val _authorization = MutableStateFlow(access.status())
    val authorization: StateFlow<ReminderAuthorization> = _authorization.asStateFlow()

    private val _exactAlarms = MutableStateFlow(center.exactAlarmsAllowed())
    val exactAlarms: StateFlow<Boolean> = _exactAlarms.asStateFlow()

    private val _beyondWindow = MutableStateFlow(0)
    val beyondWindow: StateFlow<Int> = _beyondWindow.asStateFlow()

    private val _scheduled = MutableStateFlow<List<ArmedNotification>>(emptyList())
    val scheduled: StateFlow<List<ArmedNotification>> = _scheduled.asStateFlow()

    fun attachCalendar(source: CalendarAlertSource?) {
        calendarSource = source
    }

    fun refreshStatus() {
        _authorization.value = access.status()
        _exactAlarms.value = center.exactAlarmsAllowed()
    }

    suspend fun refill() {
        operations.withLock {
            replaceWindow()
        }
    }

    fun scheduleRefill() {
        synchronized(refillLock) {
            pendingRefill?.cancel()
            pendingRefill =
                scope.launch {
                    delay(REFILL_DEBOUNCE_MS)
                    refill()
                }
        }
    }

    suspend fun requestPermissionIfNeeded(forTest: Boolean = false) {
        if (!forTest) {
            val prefs = settings?.reminderNotifications()
            if (prefs != null && !prefs.notificationsEnabled) return
        }
        val current = access.status()
        _authorization.value = current
        if (current != ReminderAuthorization.NOT_DETERMINED) return
        _authorization.value = access.request()
        _exactAlarms.value = center.exactAlarmsAllowed()
    }

    suspend fun sendTest(): Boolean {
        requestPermissionIfNeeded(forTest = true)
        if (_authorization.value != ReminderAuthorization.ALLOWED) return false
        val fireAtMs = clock.millis() + TEST_DELAY_MS
        val test =
            ArmedNotification(
                identifier = ReminderNotificationIds.TEST_IDENTIFIER,
                channel = NotificationChannelId.REMINDERS,
                title = strings.testTitle,
                body = strings.testBody,
                fireAtMs = fireAtMs,
                tap =
                    NotificationTap.Reminder(
                        reminderId = TEST_REMINDER_ID,
                        targetType = "reminder",
                        targetId = TEST_REMINDER_ID,
                        vaultId = vaultId
                    ),
                category = NotificationCategory.NONE
            )
        scope.launch {
            delay(TEST_DELAY_MS)
            center.postNow(test)
        }
        return true
    }

    fun forget(reminderId: String) {
        val ids = ReminderNotificationIds.allReminderIdentifiers(reminderId)
        center.removeDelivered(ids)
        scope.launch {
            operations.withLock {
                center.cancel(ids)
                _scheduled.value = _scheduled.value.filterNot { it.identifier in ids }
            }
        }
    }

    suspend fun forgetCalendarAlert(alertId: String) {
        operations.withLock {
            removeCalendarAlertLocked(alertId)
        }
    }

    suspend fun snoozeCalendarAlert(tap: NotificationTap.CalendarAlert, minutes: Int = DEFAULT_CALENDAR_SNOOZE_MIN) {
        operations.withLock {
            snoozeCalendarAlertLocked(tap, minutes)
        }
    }

    private suspend fun snoozeCalendarAlertLocked(tap: NotificationTap.CalendarAlert, minutes: Int) {
        val calendar =
            eligibleCalendar()?.takeIf {
                (tap.vaultId == null || tap.vaultId == it.vaultId) &&
                    access.status() == ReminderAuthorization.ALLOWED
            } ?: return
        val nowMs = clock.millis()
        val alerts = calendar.activeAlerts(nowMs, ReminderNotificationIds.HORIZON_MS) ?: return
        val alert = alerts.firstOrNull { it.alertId == tap.alertId && it.eventId == tap.eventId }
        val fireAtMs = nowMs + minutes * MILLIS_PER_MINUTE
        if (alert != null && alert.fireAtMs <= nowMs && fireAtMs < alert.endAtMs) {
            val removed = ReminderNotificationIds.allCalendarIdentifiers(alert.alertId).toSet()
            val armed = center.armed().filterNot { it.identifier in removed }
            removeCalendarAlertLocked(alert.alertId)
            val snoozedNotification =
                CalendarAlertFormat.notification(
                    alert = alert,
                    fireAtMs = fireAtMs,
                    vaultId = calendar.vaultId,
                    strings = strings,
                    zone = zoneProvider(),
                    snoozed = true
                )
            if (reserveSlotLocked(snoozedNotification.identifier, armed)) {
                center.arm(listOf(snoozedNotification), nowMs)
            }
        }
    }

    suspend fun clearAll(onlyThisVault: Boolean = false) {
        synchronized(refillLock) {
            pendingRefill?.cancel()
            pendingRefill = null
        }
        operations.withLock {
            val targetVault = if (onlyThisVault) vaultId else null
            removeManagedNotificationsLocked(keepTest = false, onlyVaultId = targetVault)
        }
    }

    private fun eligibleCalendar(): CalendarAlertSource? = calendarSource?.takeIf { source ->
        (vaultId == null || source.vaultId == vaultId) && source.isEnabled()
    }

    private suspend fun replaceWindow() {
        val auth = access.status()
        _authorization.value = auth
        _exactAlarms.value = center.exactAlarmsAllowed()

        val preferences =
            settings?.reminderNotifications()
                ?: ReminderNotificationSettings(notificationsEnabled = true, repeatIntervalMinutes = null)

        val activeTasks = tasksOn()
        val calendar = if (preferences.notificationsEnabled) eligibleCalendar() else null
        val shouldSchedule =
            auth == ReminderAuthorization.ALLOWED &&
                preferences.notificationsEnabled &&
                (activeTasks || calendar != null)
        if (!shouldSchedule) {
            removeManagedNotificationsLocked(keepTest = true)
            return
        }

        val nowMs = clock.millis()
        val dueItems = if (activeTasks) due() else emptyList()
        val calendarAlerts =
            if (calendar != null) calendar.activeAlerts(nowMs, ReminderNotificationIds.HORIZON_MS) else emptyList()
        if (dueItems != null && calendarAlerts != null) {
            applyPlanLocked(
                dueItems = dueItems,
                calendarAlerts = calendarAlerts,
                calendarVaultId = calendar?.vaultId,
                nowMs = nowMs,
                repeatIntervalMinutes = preferences.repeatIntervalMinutes?.toInt()
            )
        }
    }

    private suspend fun applyPlanLocked(
        dueItems: List<DueReminderItem>,
        calendarAlerts: List<UpcomingCalendarAlert>,
        calendarVaultId: String?,
        nowMs: Long,
        repeatIntervalMinutes: Int?
    ) {
        val armed = center.armed()
        val pendingIds = armed.mapTo(HashSet(armed.size)) { it.identifier }
        val otherCount = armed.count { !ReminderNotificationIds.isManagedIdentifier(it.identifier) }
        val limit = NotificationRequestBudget.limit(reserving = ReminderSchedulePlan.WINDOW, otherRequests = otherCount)
        val testSlots = if (ReminderNotificationIds.TEST_IDENTIFIER in pendingIds) 1 else 0

        val snoozedIds = validCalendarSnoozes(armed, calendarAlerts, calendarVaultId, nowMs, limit - testSlots)
        val plan =
            ReminderSchedulePlan.make(
                due = dueItems,
                calendarAlerts = calendarAlerts,
                vaultId = vaultId,
                nowMs = nowMs,
                repeatIntervalMinutes = repeatIntervalMinutes,
                pending = pendingIds,
                strings = strings,
                locale = localeProvider(),
                zone = zoneProvider(),
                is24Hour = is24HourProvider(),
                window = maxOf(0, limit - snoozedIds.size - testSlots)
            )

        val keep = plan.notifications.mapTo(HashSet(plan.notifications.size + snoozedIds.size)) { it.identifier }
        keep.addAll(snoozedIds)
        val stale =
            pendingIds.filter { id ->
                ReminderNotificationIds.isManagedIdentifier(id) &&
                    id != ReminderNotificationIds.TEST_IDENTIFIER &&
                    id !in keep
            }
        if (stale.isNotEmpty()) {
            center.cancel(stale)
        }
        center.arm(plan.notifications, nowMs)
        _scheduled.value = plan.notifications
        _beyondWindow.value = plan.beyondWindow
        log.info("reminder window refilled", LogDetail.Count(plan.notifications.size))
    }

    private fun validCalendarSnoozes(
        armed: List<ArmedNotification>,
        alerts: List<UpcomingCalendarAlert>,
        calendarVaultId: String?,
        nowMs: Long,
        maxSlots: Int
    ): Set<String> {
        if (calendarVaultId == null || maxSlots <= 0 || alerts.isEmpty()) return emptySet()
        val endBySnoozeId = HashMap<String, Long>(alerts.size)
        for (alert in alerts) {
            val key = ReminderNotificationIds.calendarSnoozeIdentifier(alert.alertId)
            val prev = endBySnoozeId[key]
            if (prev == null || alert.endAtMs > prev) {
                endBySnoozeId[key] = alert.endAtMs
            }
        }
        return armed
            .filter { entry ->
                val endMs = endBySnoozeId[entry.identifier] ?: return@filter false
                entry.tap.vaultId == calendarVaultId && entry.fireAtMs > nowMs && entry.fireAtMs < endMs
            }
            .sortedWith(compareBy<ArmedNotification> { it.fireAtMs }.thenBy { it.identifier })
            .take(maxSlots)
            .mapTo(HashSet()) { it.identifier }
    }

    private suspend fun reserveSlotLocked(identifier: String, armed: List<ArmedNotification>): Boolean {
        val managed = armed.filter { ReminderNotificationIds.isManagedIdentifier(it.identifier) }
        val limit =
            NotificationRequestBudget.limit(
                reserving = ReminderSchedulePlan.WINDOW,
                otherRequests = armed.size - managed.size
            )
        val removable =
            managed
                .filter { entry ->
                    entry.identifier != identifier &&
                        entry.identifier != ReminderNotificationIds.TEST_IDENTIFIER &&
                        !entry.identifier.endsWith(ReminderNotificationIds.SNOOZE_SUFFIX)
                }
                .sortedWith(compareByDescending<ArmedNotification> { it.fireAtMs }.thenByDescending { it.identifier })
        val evictions =
            NotificationRequestBudget.evictions(
                identifier = identifier,
                pending = managed.map { it.identifier },
                limit = limit,
                candidates = removable.map { it.identifier }
            )
        if (evictions == null) {
            log.error("no available reminder notification slot")
            return false
        }
        if (evictions.isNotEmpty()) {
            center.cancel(evictions)
            val evictedSet = evictions.toSet()
            _scheduled.value = _scheduled.value.filterNot { it.identifier in evictedSet }
        }
        return true
    }

    private suspend fun removeCalendarAlertLocked(alertId: String) {
        val ids = ReminderNotificationIds.allCalendarIdentifiers(alertId)
        center.cancel(ids)
        center.removeDelivered(ids)
        val idSet = ids.toSet()
        _scheduled.value = _scheduled.value.filterNot { it.identifier in idSet }
    }

    private suspend fun removeManagedNotificationsLocked(keepTest: Boolean, onlyVaultId: String? = null) {
        val matcher: (String) -> Boolean = { id ->
            ReminderNotificationIds.isManagedIdentifier(id) &&
                (!keepTest || id != ReminderNotificationIds.TEST_IDENTIFIER)
        }
        val armed = center.armed()
        val armedIds =
            armed
                .filter { entry ->
                    matcher(entry.identifier) && (onlyVaultId == null || entry.tap.vaultId == onlyVaultId)
                }
                .map { it.identifier }
        if (armedIds.isNotEmpty()) {
            center.cancel(armedIds)
        }
        val deliveredIds =
            if (onlyVaultId == null) {
                center.deliveredIdentifiers().filter(matcher)
            } else {
                val ownedIds =
                    armedIds.toHashSet().apply {
                        addAll(_scheduled.value.map { it.identifier }.filter(matcher))
                    }
                center.deliveredIdentifiers().filter { it in ownedIds }
            }
        if (deliveredIds.isNotEmpty()) {
            center.removeDelivered(deliveredIds)
        }
        _scheduled.value = emptyList()
        _beyondWindow.value = 0
    }

    companion object {
        const val REFILL_DEBOUNCE_MS = 300L
        const val TEST_DELAY_MS = 2_000L
        const val TEST_REMINDER_ID = "test"
        const val DEFAULT_CALENDAR_SNOOZE_MIN = 5
        private const val MILLIS_PER_MINUTE = 60_000L
    }
}

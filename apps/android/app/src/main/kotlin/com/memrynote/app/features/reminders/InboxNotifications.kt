package com.memrynote.app.features.reminders

import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.app.seams.NotificationAccessChecking
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import com.memrynote.core.InboxReviewSettings
import java.time.Clock
import java.time.ZonedDateTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class InboxNotificationState(
    val review: InboxReviewSettings?,
    val reviewable: Long,
    val snoozedUntilMs: List<Long>
)

class InboxNotifications(
    private val center: LocalNotificationCenter,
    private val access: NotificationAccessChecking,
    private val clock: Clock,
    private val scope: CoroutineScope,
    private val vaultId: String? = null,
    private val strings: ReminderNotificationStrings = EnglishReminderNotificationStrings
) {
    private val operations = Mutex()

    suspend fun refresh(state: InboxNotificationState) {
        operations.withLock {
            val canAlert =
                access.status() == ReminderAuthorization.ALLOWED &&
                    center.notificationsEnabled(NotificationChannelId.INBOX)
            if (canAlert) {
                refreshLocked(state)
            }
        }
    }

    private suspend fun refreshLocked(state: InboxNotificationState) {
        val armed = center.armed()
        val pending = armed.map { it.identifier }.filter { it.startsWith(InboxNotificationIds.PREFIX) }
        val limit =
            NotificationRequestBudget.limit(
                reserving = NotificationRequestBudget.INBOX,
                otherRequests = armed.size - pending.size
            )
        val stale = pending.filter { it != InboxNotificationIds.TEST }
        if (stale.isNotEmpty()) {
            center.cancel(stale)
        }
        val availableSlots = maxOf(0, limit - if (InboxNotificationIds.TEST in pending) 1 else 0)
        if (availableSlots <= 0) return

        val now = ZonedDateTime.now(clock)
        val nowMs = now.toInstant().toEpochMilli()
        val toArm = ArrayList<ArmedNotification>(availableSlots)
        val reviewNotification = buildReviewNotification(state, now)
        if (reviewNotification != null) {
            toArm.add(reviewNotification)
        }
        val remainingSlots = availableSlots - toArm.size
        if (remainingSlots > 0) {
            toArm.addAll(buildSnoozeNotifications(state.snoozedUntilMs, nowMs, remainingSlots))
        }
        if (toArm.isNotEmpty()) {
            center.arm(toArm, nowMs)
        }
    }

    private fun buildReviewNotification(state: InboxNotificationState, now: ZonedDateTime): ArmedNotification? {
        val review = state.review
        val fire = if (review != null && review.enabled && state.reviewable > 0L) nextFire(review.time, now) else null
        return if (review != null && fire != null) {
            val count = state.reviewable.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            ArmedNotification(
                identifier = InboxNotificationIds.REVIEW,
                channel = NotificationChannelId.INBOX,
                title = strings.inboxReviewTitle(count),
                body = strings.inboxReviewBody,
                fireAtMs = fire.toInstant().toEpochMilli(),
                tap = NotificationTap.Inbox(vaultId = vaultId),
                category = NotificationCategory.NONE,
                localTime = review.time
            )
        } else {
            null
        }
    }

    private fun buildSnoozeNotifications(
        snoozedUntilMs: List<Long>,
        nowMs: Long,
        remainingSlots: Int
    ): List<ArmedNotification> {
        val byMinute =
            snoozedUntilMs
                .filter { it > nowMs }
                .groupBy { it / MILLIS_PER_MINUTE }
        val minutes = byMinute.keys.sorted().take(minOf(SNOOZE_WINDOW, remainingSlots))
        return minutes.mapNotNull { minute ->
            val count = byMinute[minute]?.size ?: 0
            val fireAtMs = minute * MILLIS_PER_MINUTE
            if (count > 0 && fireAtMs > nowMs) {
                ArmedNotification(
                    identifier = InboxNotificationIds.snoozeIdentifier(minute),
                    channel = NotificationChannelId.INBOX,
                    title = strings.inboxSnoozeTitle(count),
                    body = strings.inboxSnoozeBody(count),
                    fireAtMs = fireAtMs,
                    tap = NotificationTap.Inbox(vaultId = vaultId),
                    category = NotificationCategory.NONE,
                    localTime = null
                )
            } else {
                null
            }
        }
    }

    suspend fun sendTest(): Boolean {
        if (!authorize()) return false
        val test =
            ArmedNotification(
                identifier = InboxNotificationIds.TEST,
                channel = NotificationChannelId.INBOX,
                title = strings.inboxTestTitle,
                body = strings.inboxTestBody,
                fireAtMs = clock.millis() + TEST_DELAY_MS,
                tap = NotificationTap.Inbox(vaultId = vaultId),
                category = NotificationCategory.NONE,
                localTime = null
            )
        scope.launch {
            delay(TEST_DELAY_MS)
            center.postNow(test)
        }
        return true
    }

    suspend fun authorize(): Boolean {
        if (access.status() == ReminderAuthorization.NOT_DETERMINED) {
            access.request()
        }
        return access.status() == ReminderAuthorization.ALLOWED
    }

    suspend fun clearAll(onlyThisVault: Boolean = false) {
        operations.withLock {
            val targetVault = if (onlyThisVault) vaultId else null
            val ours =
                center.armed()
                    .filter { entry ->
                        entry.identifier.startsWith(InboxNotificationIds.PREFIX) &&
                            (targetVault == null || entry.tap.vaultId == targetVault)
                    }
                    .map { it.identifier }
            if (ours.isNotEmpty()) {
                center.cancel(ours)
            }
        }
    }

    companion object {
        const val SNOOZE_WINDOW = InboxNotificationIds.SNOOZE_WINDOW
        const val TEST_DELAY_MS = 2_000L
        private const val MILLIS_PER_MINUTE = 60_000L
        private const val MAX_HOUR = 23
        private const val MAX_MINUTE = 59

        fun nextFire(time: String, now: ZonedDateTime): ZonedDateTime? {
            val parts = time.split(':')
            val hour = if (parts.size == 2) parts[0].toIntOrNull()?.takeIf { it in 0..MAX_HOUR } else null
            val minute = if (parts.size == 2) parts[1].toIntOrNull()?.takeIf { it in 0..MAX_MINUTE } else null
            return if (hour != null && minute != null) {
                val today = now.withHour(hour).withMinute(minute).withSecond(0).withNano(0)
                if (today.isAfter(now)) today else today.plusDays(1)
            } else {
                null
            }
        }
    }
}

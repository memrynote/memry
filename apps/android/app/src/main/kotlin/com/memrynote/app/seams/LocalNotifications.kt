package com.memrynote.app.seams

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.net.toUri
import com.memrynote.app.MainActivity
import com.memrynote.app.R
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import java.time.ZonedDateTime
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

interface LocalNotificationCenter {
    fun notificationsEnabled(channel: NotificationChannelId): Boolean

    fun appNotificationsEnabled(): Boolean

    fun exactAlarmsAllowed(): Boolean

    suspend fun armed(): List<ArmedNotification>

    suspend fun deliveredIdentifiers(): List<String>

    suspend fun arm(notifications: List<ArmedNotification>, nowMs: Long)

    suspend fun cancel(identifiers: List<String>)

    fun removeDelivered(identifiers: List<String>)

    fun postNow(notification: ArmedNotification)
}

@Suppress("TooManyFunctions")
class AndroidNotificationCenter(
    private val context: Context,
    private val ledger: ArmedNotifications,
    private val nextLocalFireMs: (localTime: String, now: ZonedDateTime) -> Long? = ::computeNextLocalFireMs,
    private val exactAccessOverride: (() -> Boolean)? = null,
    private val log: Log = Log.app
) : LocalNotificationCenter {
    private val alarmMutex = Mutex()
    private val alarmManager: AlarmManager?
        get() = context.getSystemService(AlarmManager::class.java)

    private val notificationManager: NotificationManager?
        get() = context.getSystemService(NotificationManager::class.java)

    fun ensureChannels() {
        val manager = notificationManager ?: return
        val reminders =
            NotificationChannel(
                NotificationChannelId.REMINDERS.id,
                context.getString(R.string.reminders_channel_reminders_name),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = context.getString(R.string.reminders_channel_reminders_description)
            }
        val inbox =
            NotificationChannel(
                NotificationChannelId.INBOX.id,
                context.getString(R.string.reminders_channel_inbox_name),
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = context.getString(R.string.reminders_channel_inbox_description)
            }
        manager.createNotificationChannels(listOf(reminders, inbox))
    }

    override fun appNotificationsEnabled(): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled()

    override fun notificationsEnabled(channel: NotificationChannelId): Boolean {
        if (!appNotificationsEnabled()) return false
        val systemChannel = notificationManager?.getNotificationChannel(channel.id)
        return systemChannel == null || systemChannel.importance != NotificationManager.IMPORTANCE_NONE
    }

    override fun exactAlarmsAllowed(): Boolean =
        exactAccessOverride?.invoke() ?: (alarmManager?.canScheduleExactAlarms() == true)

    override suspend fun armed(): List<ArmedNotification> = ledger.read()

    override suspend fun deliveredIdentifiers(): List<String> =
        notificationManager?.activeNotifications?.mapNotNull { it.tag }.orEmpty()

    override suspend fun arm(notifications: List<ArmedNotification>, nowMs: Long) {
        if (notifications.isEmpty()) return
        alarmMutex.withLock {
            val manager = alarmManager
            val armedEntries = ArrayList<ArmedNotification>(notifications.size)
            var failed = 0
            val allowExact = exactAlarmsAllowed()
            for (entry in notifications) {
                if (entry.fireAtMs > nowMs) {
                    if (manager != null && scheduleAlarm(manager, entry, allowExact)) {
                        armedEntries.add(entry)
                    } else {
                        failed += 1
                    }
                }
            }
            if (failed > 0) {
                log.error("some reminder notifications were not scheduled", LogDetail.Count(failed))
            }
            if (armedEntries.isNotEmpty()) {
                ledger.upsert(armedEntries)
            }
        }
    }

    override suspend fun cancel(identifiers: List<String>) {
        if (identifiers.isEmpty()) return
        alarmMutex.withLock {
            val manager = alarmManager
            for (identifier in identifiers) {
                val pending = findAlarmPendingIntent(identifier)
                if (pending != null) {
                    manager?.cancel(pending)
                    pending.cancel()
                }
            }
            ledger.remove(identifiers)
        }
    }

    override fun removeDelivered(identifiers: List<String>) {
        if (identifiers.isEmpty()) return
        val compat = NotificationManagerCompat.from(context)
        for (identifier in identifiers) {
            compat.cancel(identifier, NOTIFICATION_ID)
        }
    }

    @SuppressLint("MissingPermission")
    override fun postNow(notification: ArmedNotification) {
        ensureChannels()
        if (!notificationsEnabled(notification.channel)) return
        val builder =
            NotificationCompat.Builder(context, notification.channel.id)
                .setSmallIcon(R.drawable.ic_stat_memry)
                .setContentTitle(notification.title)
                .setContentText(notification.body)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setWhen(notification.fireAtMs)
                .setShowWhen(true)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setContentIntent(buildTapPendingIntent(notification))
        addCategoryActions(builder, notification)
        try {
            NotificationManagerCompat.from(context).notify(notification.identifier, NOTIFICATION_ID, builder.build())
        } catch (_: SecurityException) {
            log.notice("notification could not be posted without permission")
        }
    }

    suspend fun dropFromLedger(identifier: String) {
        ledger.remove(listOf(identifier))
    }

    suspend fun rearmAll(now: ZonedDateTime) {
        ensureChannels()
        val nowMs = now.toInstant().toEpochMilli()
        val entries = ledger.read()
        if (entries.isEmpty()) return
        val toArm = ArrayList<ArmedNotification>(entries.size)
        val missed = ArrayList<ArmedNotification>()
        val dropped = ArrayList<String>()
        for (entry in entries) {
            val localTime = entry.localTime
            if (localTime != null) {
                val nextMs = nextLocalFireMs(localTime, now)
                if (nextMs != null && nextMs > nowMs) {
                    toArm.add(entry.copy(fireAtMs = nextMs))
                } else {
                    dropped.add(entry.identifier)
                }
            } else if (entry.fireAtMs <= nowMs) {
                missed.add(entry)
                dropped.add(entry.identifier)
            } else {
                toArm.add(entry)
            }
        }
        if (dropped.isNotEmpty()) {
            ledger.remove(dropped)
        }
        for (entry in missed) {
            postNow(entry)
        }
        if (toArm.isNotEmpty()) {
            arm(toArm, nowMs)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private fun scheduleAlarm(manager: AlarmManager, entry: ArmedNotification, allowExact: Boolean): Boolean {
        val pending = buildAlarmPendingIntent(entry)
        return try {
            if (allowExact) {
                try {
                    manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.fireAtMs, pending)
                } catch (_: SecurityException) {
                    manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.fireAtMs, pending)
                }
            } else {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.fireAtMs, pending)
            }
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun buildAlarmPendingIntent(entry: ArmedNotification): PendingIntent {
        val intent =
            Intent(context, NotificationAlarmReceiver::class.java).apply {
                action = ACTION_ALARM_FIRE
                data = notificationUri(entry.identifier)
                putExtra(EXTRA_NOTIFICATION, ArmedNotifications.encodeNotification(entry))
            }
        return PendingIntent.getBroadcast(
            context,
            0,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    private fun findAlarmPendingIntent(identifier: String): PendingIntent? {
        val intent =
            Intent(context, NotificationAlarmReceiver::class.java).apply {
                action = ACTION_ALARM_FIRE
                data = notificationUri(identifier)
            }
        return PendingIntent.getBroadcast(
            context,
            0,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE
        )
    }

    private fun buildTapPendingIntent(notification: ArmedNotification): PendingIntent {
        val intent =
            Intent(context, MainActivity::class.java).apply {
                action = ACTION_NOTIFICATION_TAP
                data = notificationUri(notification.identifier)
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_NOTIFICATION_TAP, ArmedNotifications.encodeTap(notification.tap))
            }
        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    private fun addCategoryActions(builder: NotificationCompat.Builder, notification: ArmedNotification) {
        when (notification.category) {
            NotificationCategory.NONE -> Unit

            NotificationCategory.REMINDER -> {
                builder.addAction(
                    0,
                    context.getString(R.string.reminders_notification_action_snooze_15m),
                    buildActionPendingIntent(notification, ACTION_SNOOZE_REMINDER, ACTION_CODE_SNOOZE)
                )
                builder.addAction(
                    0,
                    context.getString(R.string.reminders_notification_action_dismiss),
                    buildActionPendingIntent(notification, ACTION_DISMISS, ACTION_CODE_DISMISS)
                )
            }

            NotificationCategory.CALENDAR_ALERT -> {
                builder.addAction(
                    0,
                    context.getString(R.string.reminders_notification_action_snooze_5m),
                    buildActionPendingIntent(notification, ACTION_SNOOZE_CALENDAR, ACTION_CODE_SNOOZE)
                )
                builder.addAction(
                    0,
                    context.getString(R.string.reminders_notification_action_dismiss),
                    buildActionPendingIntent(notification, ACTION_DISMISS, ACTION_CODE_DISMISS)
                )
            }
        }
    }

    private fun buildActionPendingIntent(
        notification: ArmedNotification,
        actionName: String,
        requestCode: Int
    ): PendingIntent {
        val intent =
            Intent(context, NotificationActionReceiver::class.java).apply {
                action = actionName
                data = notificationUri("${notification.identifier}/$actionName")
                putExtra(EXTRA_NOTIFICATION_TAP, ArmedNotifications.encodeTap(notification.tap))
                putExtra(EXTRA_NOTIFICATION_ID, notification.identifier)
                if (notification.category == NotificationCategory.CALENDAR_ALERT) {
                    putExtra(EXTRA_NOTIFICATION, ArmedNotifications.encodeNotification(notification))
                }
            }
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    companion object {
        const val NOTIFICATION_ID = 0
        const val NOTIFICATION_SCHEME = "memry-notification"
        const val ACTION_EXACT_ALARM_PERMISSION_CHANGED =
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED
        const val ACTION_ALARM_FIRE = "com.memrynote.app.action.NOTIFICATION_ALARM"
        const val ACTION_NOTIFICATION_TAP = "com.memrynote.app.action.NOTIFICATION_TAP"
        const val ACTION_DISMISS = "com.memrynote.app.action.NOTIFICATION_DISMISS"
        const val ACTION_SNOOZE_REMINDER = "com.memrynote.app.action.NOTIFICATION_SNOOZE_15M"
        const val ACTION_SNOOZE_CALENDAR = "com.memrynote.app.action.NOTIFICATION_SNOOZE_5M"
        const val EXTRA_NOTIFICATION = "com.memrynote.app.extra.NOTIFICATION"
        const val EXTRA_NOTIFICATION_TAP = "com.memrynote.app.extra.NOTIFICATION_TAP"
        const val EXTRA_NOTIFICATION_ID = "com.memrynote.app.extra.NOTIFICATION_ID"

        private const val ACTION_CODE_DISMISS = 1
        private const val ACTION_CODE_SNOOZE = 2
        private const val MAX_HOUR = 23
        private const val MAX_MINUTE = 59

        fun notificationUri(identifier: String): Uri = "$NOTIFICATION_SCHEME:$identifier".toUri()

        fun parseTapFromIntent(intent: Intent?): NotificationTap? {
            val tap =
                if (intent?.action == ACTION_NOTIFICATION_TAP) {
                    ArmedNotifications.decodeTap(intent.getStringExtra(EXTRA_NOTIFICATION_TAP))
                } else {
                    null
                }
            return when (tap) {
                is NotificationTap.Reminder ->
                    if (tap.targetType.isNotEmpty() && tap.targetId.isNotEmpty()) tap else null

                is NotificationTap.CalendarAlert ->
                    if (tap.alertId.isNotEmpty() && tap.eventId.isNotEmpty()) tap else null

                is NotificationTap.Inbox -> tap

                null -> null
            }
        }

        fun computeNextLocalFireMs(localTime: String, now: ZonedDateTime): Long? {
            val parts = localTime.split(':')
            val hour = if (parts.size == 2) parts[0].toIntOrNull()?.takeIf { it in 0..MAX_HOUR } else null
            val minute = if (parts.size == 2) parts[1].toIntOrNull()?.takeIf { it in 0..MAX_MINUTE } else null
            return if (hour != null && minute != null) {
                val today = now.withHour(hour).withMinute(minute).withSecond(0).withNano(0)
                val fire = if (today.isAfter(now)) today else today.plusDays(1)
                fire.toInstant().toEpochMilli()
            } else {
                null
            }
        }
    }
}

object NotificationSettingsIntents {
    fun openNotificationSettings(context: Context, center: LocalNotificationCenter, log: Log = Log.app) {
        val intent =
            if (center.appNotificationsEnabled() && !center.notificationsEnabled(NotificationChannelId.REMINDERS)) {
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    putExtra(Settings.EXTRA_CHANNEL_ID, NotificationChannelId.REMINDERS.id)
                }
            } else {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                }
            }
        launchSettings(context, intent, log)
    }

    fun openExactAlarmSettings(context: Context, log: Log = Log.app) {
        val intent =
            Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                data = "package:${context.packageName}".toUri()
            }
        launchSettings(context, intent, log)
    }

    private fun launchSettings(context: Context, intent: Intent, log: Log) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            log.notice("notification settings screen unavailable")
        }
    }
}

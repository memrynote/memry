package com.memrynote.app.seams

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.memrynote.app.app.PermissionHost
import com.memrynote.app.core.DevicePrefs

enum class ReminderAuthorization {
    NOT_DETERMINED,
    ALLOWED,
    DENIED
}

interface NotificationAccessChecking {
    fun status(): ReminderAuthorization

    suspend fun request(): ReminderAuthorization
}

class NotificationAccess internal constructor(
    private val sdkInt: Int,
    private val isPostPermissionGranted: () -> Boolean,
    private val isRemindersChannelEnabled: () -> Boolean,
    private val wasAsked: () -> Boolean,
    private val markAsked: () -> Unit,
    private val host: PermissionHost
) : NotificationAccessChecking {
    constructor(
        context: Context,
        prefs: DevicePrefs,
        host: PermissionHost,
        center: LocalNotificationCenter
    ) : this(
        sdkInt = Build.VERSION.SDK_INT,
        isPostPermissionGranted = {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                true
            } else {
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED
            }
        },
        isRemindersChannelEnabled = { center.notificationsEnabled(NotificationChannelId.REMINDERS) },
        wasAsked = { prefs.get(DevicePrefs.Keys.remindersNotificationsAsked) == true },
        markAsked = { prefs.set(DevicePrefs.Keys.remindersNotificationsAsked, true) },
        host = host
    )

    override fun status(): ReminderAuthorization = if (sdkInt >= Build.VERSION_CODES.TIRAMISU) {
        when {
            isPostPermissionGranted() && isRemindersChannelEnabled() -> ReminderAuthorization.ALLOWED
            !isPostPermissionGranted() && !wasAsked() -> ReminderAuthorization.NOT_DETERMINED
            else -> ReminderAuthorization.DENIED
        }
    } else {
        if (isRemindersChannelEnabled()) {
            ReminderAuthorization.ALLOWED
        } else {
            ReminderAuthorization.DENIED
        }
    }

    @SuppressLint("InlinedApi")
    override suspend fun request(): ReminderAuthorization {
        val before = status()
        if (before != ReminderAuthorization.NOT_DETERMINED || sdkInt < Build.VERSION_CODES.TIRAMISU) {
            return before
        }
        val answered = host.requestPermission(Manifest.permission.POST_NOTIFICATIONS)
        if (answered != null) {
            markAsked()
        }
        return status()
    }
}

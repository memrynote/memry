package com.memrynote.app.seams

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.memrynote.app.MemryApplication

class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        val tap =
            if (action in SUPPORTED_ACTIONS) {
                ArmedNotifications.decodeTap(
                    intent.getStringExtra(AndroidNotificationCenter.EXTRA_NOTIFICATION_TAP)
                )
            } else {
                null
            }
        val sourceNotification =
            if (action == AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR) {
                ArmedNotifications.decodeNotification(
                    intent.getStringExtra(AndroidNotificationCenter.EXTRA_NOTIFICATION)
                )
            } else {
                null
            }
        val graph = (context.applicationContext as? MemryApplication)?.graph
        if (action != null && tap != null && graph != null) {
            val pendingResult = goAsync()
            graph.launchIo {
                try {
                    graph.handleNotificationAction(
                        action = action,
                        tap = tap,
                        sourceNotification = sourceNotification
                    )
                } finally {
                    pendingResult.finish()
                }
            }
        }
    }

    companion object {
        private val SUPPORTED_ACTIONS =
            setOf(
                AndroidNotificationCenter.ACTION_DISMISS,
                AndroidNotificationCenter.ACTION_SNOOZE_REMINDER,
                AndroidNotificationCenter.ACTION_SNOOZE_CALENDAR
            )
    }
}

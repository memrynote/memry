package com.memrynote.app.seams

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.memrynote.app.MemryApplication

class NotificationAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val notification =
            if (intent.action == AndroidNotificationCenter.ACTION_ALARM_FIRE) {
                ArmedNotifications.decodeNotification(
                    intent.getStringExtra(AndroidNotificationCenter.EXTRA_NOTIFICATION)
                )
            } else {
                null
            }
        val graph = (context.applicationContext as? MemryApplication)?.graph
        if (notification != null && graph != null) {
            val pendingResult = goAsync()
            graph.launchIo {
                try {
                    graph.authStartup.withCloudAction { graph.notificationCenter.postNow(notification) }
                    graph.notificationCenter.dropFromLedger(notification.identifier)
                } finally {
                    pendingResult.finish()
                }
            }
        }
    }
}

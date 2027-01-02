package com.memrynote.app.seams

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.memrynote.app.MemryApplication
import java.time.ZonedDateTime

class NotificationRearmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        val graph = (context.applicationContext as? MemryApplication)?.graph
        if (action in SUPPORTED_ACTIONS && graph != null) {
            val pendingResult = goAsync()
            graph.launchIo {
                try {
                    graph.authStartup.withCloudAction {
                        graph.notificationCenter.rearmAll(ZonedDateTime.now())
                        graph.openVault.value?.reminderScheduler?.scheduleRefill()
                    }
                } finally {
                    pendingResult.finish()
                }
            }
        }
    }

    companion object {
        private val SUPPORTED_ACTIONS =
            setOf(
                Intent.ACTION_BOOT_COMPLETED,
                Intent.ACTION_MY_PACKAGE_REPLACED,
                Intent.ACTION_TIMEZONE_CHANGED,
                Intent.ACTION_TIME_CHANGED,
                AndroidNotificationCenter.ACTION_EXACT_ALARM_PERMISSION_CHANGED
            )
    }
}

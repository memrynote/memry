package com.memrynote.app.device

import android.app.NotificationManager
import android.app.UiAutomation
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.ArmedNotifications
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.testing.ScratchDir
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LocalNotificationsDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    private val instrumentation
        get() = InstrumentationRegistry.getInstrumentation()

    private val context
        get() = instrumentation.targetContext

    private fun runShell(command: String): String {
        val automation = instrumentation.getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        val fd: ParcelFileDescriptor = automation.executeShellCommand(command)
        return ParcelFileDescriptor.AutoCloseInputStream(fd).bufferedReader().use { it.readText() }
    }

    private fun grantPostNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            runShell("pm grant ${context.packageName} android.permission.POST_NOTIFICATIONS")
        }
    }

    @Test
    fun exactAlarmFiresNotificationWithTitleBodyAndChannel() = runBlocking {
        grantPostNotificationsIfNeeded()
        val pkg = context.packageName
        val ledger = ArmedNotifications(File(scratch.root, "armed.json"))
        val center = AndroidNotificationCenter(context, ledger)
        if (!center.exactAlarmsAllowed()) {
            runShell("appops set $pkg SCHEDULE_EXACT_ALARM allow")
        }
        center.ensureChannels()
        assertTrue(center.exactAlarmsAllowed())

        val id = "memry.reminder.device-exact-${System.currentTimeMillis()}"
        val nowMs = System.currentTimeMillis()
        val notification =
            ArmedNotification(
                identifier = id,
                channel = NotificationChannelId.REMINDERS,
                title = "Pay rent",
                body = "Task reminder",
                fireAtMs = nowMs + 3_000L,
                tap = NotificationTap.Reminder("device-exact", "task", "task-exact", "vault-test"),
                category = NotificationCategory.REMINDER
            )

        try {
            center.arm(listOf(notification), nowMs)
            assertTrue(center.armed().any { it.identifier == id })

            val manager = context.getSystemService(NotificationManager::class.java)!!
            var active = manager.activeNotifications.firstOrNull { it.tag == id }
            var attempts = 0
            while (active == null && attempts < 40) {
                delay(250L)
                active = manager.activeNotifications.firstOrNull { it.tag == id }
                attempts += 1
            }
            assertNotNull("Expected exact alarm to post notification $id", active)
            assertEquals("Pay rent", active!!.notification.extras.getString("android.title"))
            assertEquals("Task reminder", active.notification.extras.getString("android.text"))
            assertEquals(NotificationChannelId.REMINDERS.id, active.notification.channelId)
        } finally {
            center.cancel(listOf(id))
            center.removeDelivered(listOf(id))
        }
    }

    @Suppress("LongMethod")
    @Test
    fun inexactAlarmAppearsInDumpsysCancelRemovesItAndRearmRestoresLedger() = runBlocking {
        grantPostNotificationsIfNeeded()
        val pkg = context.packageName
        val ledger = ArmedNotifications(File(scratch.root, "armed-inexact.json"))
        val inexactCenter =
            AndroidNotificationCenter(
                context = context,
                ledger = ledger,
                exactAccessOverride = { false }
            )
        inexactCenter.ensureChannels()

        val inexactId = "memry.reminder.device-inexact-${System.currentTimeMillis()}"
        val nudgeId = "memry.inbox.review"
        val missedId = "memry.reminder.device-missed-${System.currentTimeMillis()}"
        val nowMs = System.currentTimeMillis()

        try {
            assertFalse(inexactCenter.exactAlarmsAllowed())

            val future =
                ArmedNotification(
                    identifier = inexactId,
                    channel = NotificationChannelId.REMINDERS,
                    title = "Inexact reminder",
                    body = "Task reminder",
                    fireAtMs = nowMs + 300_000L,
                    tap = NotificationTap.Reminder("device-inexact", "task", "task-inexact", "vault-test"),
                    category = NotificationCategory.REMINDER
                )
            inexactCenter.arm(listOf(future), nowMs)
            val dumpBefore = runShell("dumpsys alarm")
            assertTrue("Expected $pkg alarm in dumpsys alarm", dumpBefore.contains(pkg))
            assertEquals(1, ledger.read().size)

            // Cancel removes both alarm and ledger entry.
            inexactCenter.cancel(listOf(inexactId))
            assertTrue(ledger.read().isEmpty())

            // Re-arm restores a future entry, moves localTime to the zone wall time, and fires a past entry once.
            val exactCenter = AndroidNotificationCenter(context, ledger)
            if (!exactCenter.exactAlarmsAllowed()) {
                runShell("appops set $pkg SCHEDULE_EXACT_ALARM allow")
            }
            val tokyo = ZoneId.of("Asia/Tokyo")
            val zoneNow = ZonedDateTime.ofInstant(Instant.ofEpochMilli(nowMs), tokyo)
            val futureHour = zoneNow.plusHours(2)
            val hhmm = String.format("%02d:%02d", futureHour.hour, futureHour.minute)
            val nudge =
                ArmedNotification(
                    identifier = nudgeId,
                    channel = NotificationChannelId.INBOX,
                    title = "Time to review 2 items",
                    body = "Process today’s captures in one calm pass.",
                    fireAtMs = nowMs + 60_000L,
                    tap = NotificationTap.Inbox("vault-test"),
                    category = NotificationCategory.NONE,
                    localTime = hhmm
                )
            val missed =
                ArmedNotification(
                    identifier = missedId,
                    channel = NotificationChannelId.REMINDERS,
                    title = "Journal reminder",
                    body = "Revisit Thursday, September 24",
                    fireAtMs = nowMs - 60_000L,
                    tap = NotificationTap.Reminder("device-missed", "journal", "2026-09-24", "vault-test"),
                    category = NotificationCategory.REMINDER
                )
            ledger.write(listOf(nudge, missed))

            exactCenter.rearmAll(zoneNow)

            val remaining = ledger.read()
            assertEquals(listOf(nudgeId), remaining.map { it.identifier })
            val expectedWallMs = futureHour.withSecond(0).withNano(0).toInstant().toEpochMilli()
            assertEquals(expectedWallMs, remaining.first().fireAtMs)

            val manager = context.getSystemService(NotificationManager::class.java)!!
            val postedMissed = manager.activeNotifications.firstOrNull { it.tag == missedId }
            assertNotNull("Expected missed-while-off reminder to post once on re-arm", postedMissed)
            assertEquals("Journal reminder", postedMissed!!.notification.extras.getString("android.title"))
            assertEquals("Revisit Thursday, September 24", postedMissed.notification.extras.getString("android.text"))
        } finally {
            inexactCenter.cancel(listOf(inexactId, nudgeId, missedId))
            inexactCenter.removeDelivered(listOf(inexactId, nudgeId, missedId))
        }
    }
}

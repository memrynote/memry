package com.memrynote.app.features.reminders

import com.memrynote.app.app.PermissionHost
import com.memrynote.app.core.Log
import com.memrynote.app.seams.AndroidNotificationCenter
import com.memrynote.app.seams.ArmedNotification
import com.memrynote.app.seams.ArmedNotifications
import com.memrynote.app.seams.NotificationAccess
import com.memrynote.app.seams.NotificationCategory
import com.memrynote.app.seams.NotificationChannelId
import com.memrynote.app.seams.NotificationTap
import com.memrynote.app.seams.ReminderAuthorization
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.util.Locale
import kotlin.io.path.createTempDirectory
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderPresetsAndAccessTest {
    private val silentLog = Log.capturing { _, _ -> }

    private fun local(year: Int, month: Int, day: Int, hour: Int, zone: ZoneId = ZoneOffset.UTC): ZonedDateTime =
        ZonedDateTime.of(year, month, day, hour, 0, 0, 0, zone)

    @Test
    fun presetsAndTimeLabelsMatchDesktopAndIosRules() {
        // Wednesday 2026-01-14
        assertEquals(local(2026, 1, 14, 16), ReminderPresets.laterToday(local(2026, 1, 14, 12)))
        assertEquals(local(2026, 1, 14, 20), ReminderPresets.laterToday(local(2026, 1, 14, 18)))
        assertEquals(local(2026, 1, 15, 9), ReminderPresets.laterToday(local(2026, 1, 14, 21)))

        assertEquals(local(2026, 1, 19, 9), ReminderPresets.nextMonday(9, local(2026, 1, 14, 12)))
        // Sunday 18th -> Monday 19th; Monday 19th -> Monday 26th
        assertEquals(local(2026, 1, 19, 9), ReminderPresets.nextMonday(9, local(2026, 1, 18, 12)))
        assertEquals(local(2026, 1, 26, 9), ReminderPresets.nextMonday(9, local(2026, 1, 19, 12)))

        // Month clamping: Jan 31 + 1 month -> Feb 28
        assertEquals(local(2026, 2, 28, 9), ReminderPresets.inMonths(1, 9, local(2026, 1, 31, 12)))

        val now = local(2026, 1, 14, 12).toInstant()
        val standard = ReminderPresets.standard(now, zone = ZoneOffset.UTC)
        assertEquals(listOf("later-today", "tomorrow", "next-week", "in-one-month"), standard.map { it.id })
        assertEquals(local(2026, 1, 15, 9).toInstant(), standard[1].instant)
        assertEquals(local(2026, 2, 14, 9).toInstant(), standard[3].instant)

        val snooze = ReminderPresets.snooze(now, zone = ZoneOffset.UTC)
        assertEquals(listOf("in-15-min", "in-1-hour", "in-3-hours", "tomorrow-morning"), snooze.map { it.id })
        assertEquals(now.plusSeconds(15 * 60), snooze[0].instant)

        val fmt = ReminderTimeFormat(Locale.US, is24Hour = false)
        assertEquals(
            "Today at 3:00 PM",
            ReminderPresets.text(local(2026, 1, 14, 15).toInstant(), now, ZoneOffset.UTC, fmt)
        )
        assertEquals(
            "Tomorrow at 9:00 AM",
            ReminderPresets.text(local(2026, 1, 15, 9).toInstant(), now, ZoneOffset.UTC, fmt)
        )
        assertEquals(
            "Sunday at 9:00 AM",
            ReminderPresets.text(local(2026, 1, 18, 9).toInstant(), now, ZoneOffset.UTC, fmt)
        )
        assertEquals(
            "Feb 5 at 9:00 AM",
            ReminderPresets.text(local(2026, 2, 5, 9).toInstant(), now, ZoneOffset.UTC, fmt)
        )
        assertEquals(
            "Jan 5, 2027 at 9:00 AM",
            ReminderPresets.text(local(2027, 1, 5, 9).toInstant(), now, ZoneOffset.UTC, fmt)
        )

        // ISO contract: parses with or without fractional seconds; formats UTC with milliseconds.
        val withFrac = ReminderPresets.instant("2026-01-14T11:00:00.000Z")
        val withoutFrac = ReminderPresets.instant("2026-01-14T11:00:00Z")
        assertNotNull(withFrac)
        assertEquals(withFrac, withoutFrac)
        assertEquals("2026-01-14T11:00:00.000Z", ReminderPresets.iso(withFrac!!))
        assertNull(ReminderPresets.instant("bad"))
    }

    @Test
    fun notificationAccessStatusAndRequestAcrossApiLevels() = runTest {
        var hostAnswer: Boolean? = true
        var granted = false
        var channelEnabled = true
        var asked = false
        val host =
            object : PermissionHost {
                override suspend fun requestPermission(permission: String): Boolean? {
                    val result = hostAnswer
                    if (result == true) granted = true
                    return result
                }

                override fun shouldShowRationale(permission: String): Boolean = false

                override fun isInMultiWindowMode(): Boolean = false
            }

        // API 31 & 32: no runtime permission, depends only on channel enabled.
        val api31 = NotificationAccess(31, { true }, { channelEnabled }, { false }, {}, host)
        assertEquals(ReminderAuthorization.ALLOWED, api31.status())
        channelEnabled = false
        assertEquals(ReminderAuthorization.DENIED, api31.status())

        val api32 = NotificationAccess(32, { true }, { true }, { false }, {}, host)
        assertEquals(ReminderAuthorization.ALLOWED, api32.status())

        // API 33+: starts NOT_DETERMINED; no activity keeps NOT_DETERMINED without marking asked.
        channelEnabled = true
        val api33 = NotificationAccess(33, { granted }, { channelEnabled }, { asked }, { asked = true }, host)
        assertEquals(ReminderAuthorization.NOT_DETERMINED, api33.status())
        hostAnswer = null
        assertEquals(ReminderAuthorization.NOT_DETERMINED, api33.request())
        assertEquals(false, asked)

        // Denied marks asked and moves to DENIED.
        hostAnswer = false
        assertEquals(ReminderAuthorization.DENIED, api33.request())
        assertTrue(asked)

        // Granted with channel enabled -> ALLOWED; channel disabled -> DENIED.
        granted = true
        assertEquals(ReminderAuthorization.ALLOWED, api33.status())
        channelEnabled = false
        assertEquals(ReminderAuthorization.DENIED, api33.status())
    }

    @Test
    fun armedLedgerRoundTripIgnoresUnknownKeysAndRecoversFromCorruption() = runTest {
        val dir = createTempDirectory("armed-ledger").toFile()
        try {
            val file = File(dir, "armed.json")
            val ledger = ArmedNotifications(file = file, log = silentLog)
            val entry =
                ArmedNotification(
                    identifier = "memry.reminder.r1",
                    channel = NotificationChannelId.REMINDERS,
                    title = "Pay rent",
                    body = "Task reminder",
                    fireAtMs = 1_790_000_060_000L,
                    tap = NotificationTap.Reminder("r1", "task", "t1", "v1"),
                    category = NotificationCategory.REMINDER,
                    localTime = null
                )
            ledger.upsert(listOf(entry))
            assertEquals(listOf(entry), ledger.read())

            // Unknown keys in future versions are ignored cleanly.
            val withUnknown =
                """{"version":1,"futureField":"ignored","items":[{
                    "identifier":"memry.inbox.review","channel":"inbox","title":"Time to review 1 item",
                    "body":"Process today’s captures in one calm pass.","fireAtMs":1790000120000,
                    "tap":{"type":"inbox","vaultId":"v1"},"localTime":"09:00","extra":42
                }]}"""
            file.writeText(withUnknown)
            val decoded = ledger.read()
            assertEquals(1, decoded.size)
            assertEquals("memry.inbox.review", decoded.first().identifier)
            assertEquals("09:00", decoded.first().localTime)

            // Timezone helper moves wall-clock nudge to the new zone's wall time.
            val tokyoNow = ZonedDateTime.of(2026, 9, 24, 8, 0, 0, 0, ZoneId.of("Asia/Tokyo"))
            val expectedTokyo9am =
                ZonedDateTime.of(2026, 9, 24, 9, 0, 0, 0, ZoneId.of("Asia/Tokyo"))
                    .toInstant()
                    .toEpochMilli()
            assertEquals(expectedTokyo9am, AndroidNotificationCenter.computeNextLocalFireMs("09:00", tokyoNow))

            // Corrupt JSON is logged and replaced with an empty version-1 ledger.
            file.writeText("{not valid json")
            assertTrue(ledger.read().isEmpty())
            assertTrue(file.readText().contains("\"version\":1"))
        } finally {
            dir.deleteRecursively()
        }
    }
}

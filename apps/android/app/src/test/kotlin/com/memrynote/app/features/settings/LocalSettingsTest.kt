package com.memrynote.app.features.settings

import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.seams.StoragePaths
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class LocalSettingsTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class MemoryQueueStorage : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun readsDefaultsAndFallsBackOnUnknownRawValues() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry =
            Telemetry(
                store = MemoryQueueStorage(),
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        val settings =
            LocalSettings(
                prefs = prefs,
                telemetry = telemetry,
                scope = backgroundScope,
                nowMs = { 10_000L },
                defaultWeekStartProvider = { WeekStart.MONDAY }
            )

        assertEquals(ClockFormat.SYSTEM, settings.clockFormat.value)
        assertEquals(DateFormatChoice.SYSTEM, settings.dateFormat.value)
        assertEquals(WeekStart.MONDAY, settings.weekStart.value)
        assertNull(settings.newNotesFolder.value)
        assertTrue(settings.spellCheck.value)
        assertTrue(settings.usageMetrics.value)
        assertEquals(AttachmentDownload.WIFI, settings.attachmentDownload.value)
        assertEquals(ImageFiling.EMBED, settings.imageFiling.value)
        assertTrue(settings.askEveryTime.value)
        assertTrue(settings.journalShowTasks.value)
        assertFalse(settings.journalShowStats.value)
        assertEquals("journal", settings.journalFolder.value)
        assertEquals("YYYY-MM-DD", settings.journalDateFormat.value)
        assertFalse(settings.perDayTemplates.value)
        assertEquals(EditorWidth.NORMAL, settings.editorWidth.value)
        assertNull(settings.journalFullWidth.value)
        assertFalse(settings.journalIsFullWidth)
        assertTrue(settings.widgetContent.value)
        assertNull(settings.lastSyncedAt.value)
        assertEquals(AppFeature.entries.toSet(), settings.enabledFeatures.value)

        prefs.set(DevicePrefs.Keys.settingsClockFormat, "bogus")
        prefs.set(DevicePrefs.Keys.settingsDateFormat, "bogus")
        prefs.set(DevicePrefs.Keys.settingsAttachmentDownload, "bogus")
        prefs.set(DevicePrefs.Keys.settingsInboxImageFiling, "bogus")
        prefs.set(DevicePrefs.Keys.settingsEditorWidth, "bogus")
        settings.reload()

        assertEquals(ClockFormat.SYSTEM, settings.clockFormat.value)
        assertEquals(DateFormatChoice.SYSTEM, settings.dateFormat.value)
        assertEquals(AttachmentDownload.WIFI, settings.attachmentDownload.value)
        assertEquals(ImageFiling.EMBED, settings.imageFiling.value)
        assertEquals(EditorWidth.NORMAL, settings.editorWidth.value)
    }

    @Test
    fun persistsEverySettingKeyWithCanonicalRawValues() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry =
            Telemetry(
                store = MemoryQueueStorage(),
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        val settings = LocalSettings(prefs = prefs, telemetry = telemetry, scope = backgroundScope)

        settings.setClockFormat(ClockFormat.H24)
        settings.setDateFormat(DateFormatChoice.ISO)
        settings.setWeekStart(WeekStart.SUNDAY)
        settings.setNewNotesFolder("Work/Notes")
        settings.setSpellCheck(false)
        settings.setAttachmentDownload(AttachmentDownload.ALWAYS)
        settings.setImageFiling(ImageFiling.LINK)
        settings.setAskEveryTime(false)
        settings.setJournalShowTasks(false)
        settings.setJournalShowStats(true)
        settings.setJournalFolder("daily")
        settings.setJournalDateFormat("DD.MM.YYYY")
        settings.setPerDayTemplates(true)
        settings.setEditorWidth(EditorWidth.FULL)
        settings.setJournalFullWidth(false)
        settings.setWidgetContent(false)
        settings.setLastSyncedAt(1_700_000_001_000L)

        assertEquals("24h", prefs.get(DevicePrefs.Keys.settingsClockFormat))
        assertEquals("YYYY-MM-DD", prefs.get(DevicePrefs.Keys.settingsDateFormat))
        assertEquals("sunday", prefs.get(DevicePrefs.Keys.settingsWeekStart))
        assertEquals("Work/Notes", prefs.get(DevicePrefs.Keys.settingsNewNotesFolder))
        assertEquals("always", prefs.get(DevicePrefs.Keys.settingsAttachmentDownload))
        assertEquals("link", prefs.get(DevicePrefs.Keys.settingsInboxImageFiling))
        assertEquals("full", prefs.get(DevicePrefs.Keys.settingsEditorWidth))
        assertFalse(settings.journalIsFullWidth)
        assertEquals(false, prefs.get(DevicePrefs.Keys.settingsWidgetContent))
        assertEquals(1_700_000_001_000L, prefs.get(DevicePrefs.Keys.settingsLastSyncedAt))
    }

    @Test
    fun refusesTurningOffLastNonCalendarShippedModule() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry =
            Telemetry(
                store = MemoryQueueStorage(),
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        val settings = LocalSettings(prefs = prefs, telemetry = telemetry, scope = backgroundScope)

        assertFalse(SettingsFeatureGates.isShipped(AppFeature.HOME))
        assertTrue(settings.set(AppFeature.INBOX, false))
        assertTrue(settings.set(AppFeature.JOURNAL, false))
        // Calendar is still on, but Tasks is the last non-calendar shipped module -> refused.
        assertFalse(settings.set(AppFeature.TASKS, false))
        assertTrue(settings.isOn(AppFeature.TASKS))
        // Calendar itself can still be turned off.
        assertTrue(settings.set(AppFeature.CALENDAR, false))
        assertFalse(settings.isOn(AppFeature.CALENDAR))
    }

    @Test
    fun throttlesSettingChangedAtFiveSecondsAndDoesNotTrackUsageMetrics() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val telemetry =
            Telemetry(
                store = MemoryQueueStorage(),
                scope = backgroundScope,
                clock = { 1_700_000_000_000L },
                dispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )
        telemetry.start(
            context =
                TelemetryContext(
                    installId = "11111111-1111-4111-8111-111111111111",
                    sessionId = "22222222-2222-4222-8222-222222222222",
                    appVersion = "0.1.0",
                    buildChannel = "production",
                    locale = "en-US",
                    timezoneOffsetMinutes = 0,
                    arch = "arm64"
                ),
            allowed = true,
            enabled = true,
            previousVersion = null
        )

        var now = 1_000L
        val settings =
            LocalSettings(
                prefs = prefs,
                telemetry = telemetry,
                scope = backgroundScope,
                nowMs = { now }
            )

        settings.setClockFormat(ClockFormat.H12)
        now = 5_999L
        settings.setClockFormat(ClockFormat.H24)
        now = 6_000L
        settings.setClockFormat(ClockFormat.SYSTEM)
        settings.setImageFiling(ImageFiling.LINK)
        settings.setLastSyncedAt(1234L)
        settings.setJournalFullWidth(true)
        runCurrent()

        val tracked = telemetry.pending().filter { it.name == TelemetryEventName.SETTING_CHANGED }
        assertEquals(3, tracked.size)
        assertTrue(tracked.all { it.surface == TelemetrySurface.SETTINGS && it.action == "changed" })
        assertEquals(
            listOf("clockFormat", "clockFormat", "inbox.imageFiling"),
            tracked.map { it.dimensions?.get("setting") }
        )

        // Turning usageMetrics off disables telemetry rather than emitting setting_changed.
        settings.setUsageMetrics(false)
        runCurrent()
        assertTrue(telemetry.pending().isEmpty())
    }
}

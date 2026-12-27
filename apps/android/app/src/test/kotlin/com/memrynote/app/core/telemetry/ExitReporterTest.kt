package com.memrynote.app.core.telemetry

import android.app.ApplicationExitInfo
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.app.seams.StoragePaths
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class ExitReporterTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private class MemoryQueueStorage : TelemetryQueueStorage {
        var saved: List<TelemetryEvent> = emptyList()

        override fun load(): List<TelemetryEvent> = saved

        override fun save(events: List<TelemetryEvent>) {
            saved = events
        }
    }

    @Test
    fun reportsNewCrashNativeCrashAndAnrAndAdvancesStoredTimestamp() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope)
        prefs.loaded.await()
        prefs.set(DevicePrefs.Keys.telemetryLastExitTimestamp, 1_000L)

        val storage = MemoryQueueStorage()
        val telemetry =
            Telemetry(
                store = storage,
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

        val exits =
            listOf(
                // At or before stored timestamp -> ignored.
                ProcessExitRecord(ApplicationExitInfo.REASON_CRASH, 0, timestampMs = 900L),
                ProcessExitRecord(ApplicationExitInfo.REASON_CRASH, 0, timestampMs = 1_000L),
                // Ignored non-crash reason.
                ProcessExitRecord(ApplicationExitInfo.REASON_USER_REQUESTED, 0, timestampMs = 1_500L),
                // New crash, native crash, ANR.
                ProcessExitRecord(ApplicationExitInfo.REASON_CRASH, 0, timestampMs = 2_000L),
                ProcessExitRecord(ApplicationExitInfo.REASON_CRASH_NATIVE, 11, timestampMs = 3_000L),
                ProcessExitRecord(ApplicationExitInfo.REASON_ANR, 0, timestampMs = 4_000L)
            )
        val reporter = ExitReporter(source = { exits }, prefs = prefs, telemetry = telemetry)

        reporter.report()

        val reported = telemetry.pending().drop(1) // skip app_started
        assertEquals(3, reported.size)

        assertEquals(TelemetryEventName.APP_CRASHED, reported[0].name)
        assertEquals(TelemetrySurface.APP, reported[0].surface)
        assertEquals("unclean_shutdown", reported[0].action)
        assertEquals(TelemetryResult.FAILED, reported[0].result)
        assertEquals("exit_info", reported[0].source)
        assertEquals("JAVA_CRASH", reported[0].errorCode)

        assertEquals(TelemetryEventName.APP_CRASHED, reported[1].name)
        assertEquals("NATIVE_CRASH:SIG11", reported[1].errorCode)
        assertEquals("exit_info", reported[1].source)

        assertEquals(TelemetryEventName.APP_ERROR_SEEN, reported[2].name)
        assertEquals("hang", reported[2].action)
        assertEquals("exit_info", reported[2].source)
        assertEquals("APP_HANG", reported[2].errorCode)

        assertEquals(4_000L, prefs.get(DevicePrefs.Keys.telemetryLastExitTimestamp))
        assertTrue(storage.saved.size >= 4)

        // Running again with the same exit list queues nothing new.
        reporter.report()
        assertEquals(3, telemetry.pending().drop(1).size)
    }
}

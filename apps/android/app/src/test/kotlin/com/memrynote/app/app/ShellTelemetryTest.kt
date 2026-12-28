package com.memrynote.app.app

import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.core.telemetry.TelemetrySurface
import java.net.URI
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ShellTelemetryTest {
    private class MemoryQueueStorage : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun mapsEveryDeepLinkTargetCase() {
        val cases =
            listOf(
                "memry://calendar" to "calendar",
                "memry://CALENDAR/event/123" to "calendar",
                "memry://task/t-1" to "task",
                "memry://project/p-1" to "project",
                "memry://note/n-1" to "note",
                "memry://notes" to "notes",
                "memry://journal/2026-09-24" to "journal",
                "memry://inbox/i-1" to "inbox",
                "memry://tasks?tab=today" to "tasks",
                "memry://search" to "search",
                "memry://capture?kind=task" to "capture",
                "memry://new/note" to "new",
                "memry://open?id=secret-note-id" to "open",
                "memry://pair?code=secret" to "pair",
                "memry://oauth?code=abc" to "oauth",
                "memry://billing/start" to "billing_start",
                "memry://billing/complete" to "billing_complete",
                "memry://billing/other" to "billing",
                "memry://billing" to "billing",
                "memry:///oauth/callback?state=xyz" to "oauth",
                "memry://something-else/path" to "unknown",
                "memry:///other" to "unknown"
            )

        for ((raw, expected) in cases) {
            assertEquals("target for $raw", expected, DeepLinkTelemetry.target(URI.create(raw)))
        }
    }

    @Test
    fun tracksPageViewsAndOnlyMemryDeepLinksWithoutLeakingUri() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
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

        for (page in TelemetryPage.entries) {
            pageViewed(page, telemetry)
        }
        DeepLinkTelemetry.opened(URI.create("https://memrynote.com/open?id=secret"), telemetry)
        DeepLinkTelemetry.opened(URI.create("memry://open?id=secret-note-id"), telemetry)
        runCurrent()

        val events = telemetry.pending().drop(1) // drop app_started
        assertEquals(TelemetryPage.entries.size + 1, events.size)

        TelemetryPage.entries.forEachIndexed { index, page ->
            val event = events[index]
            assertEquals(TelemetryEventName.PAGE_VIEWED, event.name)
            assertEquals(page.surface, event.surface)
            assertEquals("viewed", event.action)
            assertEquals(page.objectType, event.objectType)
        }

        val linkEvent = events.last()
        assertEquals(TelemetryEventName.DEEP_LINK_OPENED, linkEvent.name)
        assertEquals(TelemetrySurface.APP, linkEvent.surface)
        assertEquals("opened", linkEvent.action)
        assertEquals(mapOf("target" to "open"), linkEvent.dimensions)
        assertFalse(linkEvent.toString().contains("secret-note-id"))
    }
}

package com.memrynote.app.app.links

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLinkTest {
    private data class LinkCase(val raw: String, val expected: AppLink.Destination, val built: String = raw)

    private val supportedCases =
        listOf(
            LinkCase("memry://task/t-1", AppLink.Destination.Task("t-1")),
            LinkCase("memry://project/p-1", AppLink.Destination.Project("p-1")),
            LinkCase("memry://note/n-1", AppLink.Destination.Note("n-1")),
            LinkCase("memry://journal/2026-09-24", AppLink.Destination.JournalDay("2026-09-24")),
            LinkCase("memry://journal/today", AppLink.Destination.JournalToday),
            LinkCase("memry://journal", AppLink.Destination.JournalToday, "memry://journal/today"),
            LinkCase("memry://inbox/i-1", AppLink.Destination.InboxItem("i-1")),
            LinkCase("memry://inbox", AppLink.Destination.Inbox),
            LinkCase(
                "memry://calendar?date=2026-09-24&event=event:abc",
                AppLink.Destination.Calendar(date = "2026-09-24", event = "event:abc")
            ),
            LinkCase(
                "memry://calendar/event/ev-42?date=2026-09-24",
                AppLink.Destination.Calendar(date = "2026-09-24", event = "ev-42"),
                "memry://calendar?date=2026-09-24&event=ev-42"
            ),
            LinkCase("memry://calendar", AppLink.Destination.Calendar(date = null, event = null)),
            LinkCase("memry://tasks", AppLink.Destination.Tasks(TasksTarget.Current)),
            LinkCase("memry://tasks?tab=today", AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.TODAY))),
            LinkCase("memry://tasks?tab=tomorrow", AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.TOMORROW))),
            LinkCase("memry://tasks?tab=next7", AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.NEXT7))),
            LinkCase("memry://tasks?tab=all", AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.ALL))),
            LinkCase("memry://tasks?filter=flt-1", AppLink.Destination.Tasks(TasksTarget.Filter("flt-1"))),
            LinkCase("memry://notes", AppLink.Destination.Notes),
            LinkCase("memry://search", AppLink.Destination.Search),
            LinkCase("memry://capture", AppLink.Destination.Capture(kind = null)),
            LinkCase("memry://capture?kind=inbox", AppLink.Destination.Capture(CaptureKindName.INBOX)),
            LinkCase("memry://capture?kind=task", AppLink.Destination.Capture(CaptureKindName.TASK)),
            LinkCase("memry://capture?kind=note", AppLink.Destination.Capture(CaptureKindName.NOTE)),
            LinkCase("memry://capture?kind=journal", AppLink.Destination.Capture(CaptureKindName.JOURNAL)),
            LinkCase("memry://new/task", AppLink.Destination.NewTask),
            LinkCase("memry://new/note", AppLink.Destination.NewNote)
        )

    @Test
    fun parsesAndRoundTripsEverySupportedDestination() {
        for (entry in supportedCases) {
            val parsed = AppLink.parse(entry.raw)
            assertNotNull("expected ${entry.raw} to parse", parsed)
            assertEquals("mismatch for ${entry.raw}", AppLink(entry.expected), parsed)
            assertEquals("built URI mismatch for ${entry.raw}", entry.built, parsed?.toUriString())
            assertEquals("round-trip failed for ${entry.raw}", AppLink(entry.expected), AppLink.parse(entry.built))
        }
    }

    @Test
    fun percentEncodesAndDecodesIdsWithReservedCharacters() {
        val trickyId = "a/b?c#d%20e f+g&h=i"
        val taskLink = AppLink(AppLink.Destination.Task(trickyId), vaultId = "v/1&2=3")
        assertEquals(taskLink, AppLink.parse(taskLink.toUriString()))

        val filterLink = AppLink(AppLink.Destination.Tasks(TasksTarget.Filter(trickyId)), vaultId = "v-1")
        assertEquals(filterLink, AppLink.parse(filterLink.toUriString()))

        val desktopCalendar = AppLink.parse("memry://calendar/event/ev%2F1%20two?date=2026-09-24&vault=v1")
        assertEquals(
            AppLink(AppLink.Destination.Calendar(date = "2026-09-24", event = "ev/1 two"), vaultId = "v1"),
            desktopCalendar
        )
    }

    @Test
    fun acceptsVaultAndIgnoresFragmentsLabelAndUnknownQueryItems() {
        assertEquals(
            AppLink(AppLink.Destination.Note("n-9"), vaultId = "vault-a"),
            AppLink.parse("memry://note/n-9?label=Meeting%20Notes&vault=vault-a&extra=1#Heading")
        )
        assertEquals(
            AppLink(AppLink.Destination.Note("n-9")),
            AppLink.parse("memry://note/n-9#^b3")
        )
        assertEquals(
            AppLink(AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.TODAY)), vaultId = "vault-b"),
            AppLink.parse("memry://tasks?tab=today&vault=vault-b&foo=bar")
        )
        assertEquals(
            AppLink(AppLink.Destination.Calendar(date = null, event = "ev1")),
            AppLink.parse("memry://calendar?date=bad&event=ev1")
        )
    }

    @Test
    fun rejectsMalformedUnlistedAndOversizedUrls() {
        val rejected =
            listOf(
                "https://memrynote.com/task/1",
                "memry://bogus/1",
                "memry://task",
                "memry://task/",
                "memry://task/a/b",
                "memry://project",
                "memry://note",
                "memry://journal/not-a-date",
                "memry://journal/2026-02-30",
                "memry://journal/2026-09-24/extra",
                "memry://inbox/a/b",
                "memry://calendar/other/1",
                "memry://calendar/event",
                "memry://calendar/event/",
                "memry://tasks/extra",
                "memry://tasks?tab=archived",
                "memry://tasks?tab=bogus",
                "memry://tasks?filter=",
                "memry://tasks?tab=today&filter=f1",
                "memry://notes/n1",
                "memry://search/q",
                "memry://capture?kind=bogus",
                "memry://capture/extra",
                "memry://new",
                "memry://new/project",
                "memry://new/task/extra",
                "memry://task/%FF",
                "memry://task/t-1?vault=%FF",
                "memry://task/t-1?vault=",
                "memry://task/t-1?vault",
                "memry://task/" + "a".repeat(AppLink.MAX_URL_LENGTH)
            )
        for (raw in rejected) {
            assertNull("expected $raw to be rejected", AppLink.parse(raw))
        }
    }

    @Test
    fun buildsVaultScopedContinuationLinksWithoutPlaintextAndRejectsInvalidDates() {
        val noteLink = ContinuationItem.Note("n-42").toAppLink("vault-7")
        assertEquals("memry://note/n-42?vault=vault-7", noteLink?.toUriString())
        assertEquals(ContinuationItem.Note("n-42"), noteLink?.toContinuationItem())

        val taskLink = ContinuationItem.Task("t-9").toAppLink("vault-7")
        assertEquals("memry://task/t-9?vault=vault-7", taskLink?.toUriString())
        assertEquals(ContinuationItem.Task("t-9"), taskLink?.toContinuationItem())

        val dayLink = ContinuationItem.JournalDay("2026-09-24").toAppLink("vault-7")
        assertEquals("memry://journal/2026-09-24?vault=vault-7", dayLink?.toUriString())
        assertEquals(ContinuationItem.JournalDay("2026-09-24"), dayLink?.toContinuationItem())

        assertNull(ContinuationItem.JournalDay("2026-02-30").toAppLink("vault-7"))
        assertNull(ContinuationItem.Note("n-42").toAppLink(""))
        assertTrue(AppLink.isValidDateKey("2024-02-29"))
        assertFalse(AppLink.isValidDateKey("2025-02-29"))
    }
}

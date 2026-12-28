package com.memrynote.app.app.links

import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AppLinksAndRoutingTest {
    private class MemoryQueueStorage : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun appLinksRecordsTelemetryFirstConsumesOnceAndLogsUnknownHosts() = runTest {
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

        val logs = ArrayList<String>()
        val links = AppLinks(telemetry = telemetry, log = Log.capturing { _, msg -> logs.add(msg) })

        assertTrue(links.accept("memry://note/secret-note-id?vault=v-1"))
        assertEquals(AppLink(AppLink.Destination.Note("secret-note-id"), vaultId = "v-1"), links.take())
        assertNull(links.take())

        assertFalse(links.accept("memry://open?id=secret-note-id"))
        assertTrue(logs.contains("a link for an unknown target was ignored"))

        var rawHandled: String? = null
        links.registerRawHost("pair") { rawHandled = it }
        assertTrue(links.accept("memry://pair?code=1234"))
        assertEquals("memry://pair?code=1234", rawHandled)

        runCurrent()
        val openedEvents = telemetry.pending().filter { it.name == TelemetryEventName.DEEP_LINK_OPENED }
        assertEquals(listOf("note", "open", "pair"), openedEvents.map { it.dimensions?.get("target") })
        assertTrue(openedEvents.none { it.toString().contains("secret-note-id") })
    }

    private fun recordingShell(log: MutableList<String>, today: () -> String): AppLinkShell = AppLinkShell(
        openVaultId = "v-1",
        isShown = { it != VaultTab.HOME },
        today = today,
        openTask = { log.add("task:$it") },
        openProject = { log.add("project:$it") },
        openNote = { log.add("note:$it") },
        openNotesRoot = { log.add("notes") },
        openJournalDay = { log.add("journal:$it") },
        openInboxItem = { log.add("inboxItem:$it") },
        openInbox = { log.add("inbox") },
        openCalendar = { d, e -> log.add("calendar:$d:$e") },
        openTasksCurrent = { log.add("tasks:current") },
        openTasksTab = { log.add("tasks:tab:${it.id}") },
        openTasksFilter = { log.add("tasks:filter:$it") },
        openSearch = { log.add("search") },
        openCapture = { log.add("capture:${it?.id}") },
        newTask = { log.add("newTask") },
        newNote = { log.add("newNote") },
        prepareForNavigation = { log.add("prepare") }
    )

    @Test
    fun routesEveryDestinationAndResolvesJournalTodayFreshly() {
        val log = ArrayList<String>()
        var today = "2099-06-15"
        val shell = recordingShell(log) { today }

        val firstWave =
            listOf(
                AppLink.Destination.Task("t1"),
                AppLink.Destination.Project("p1"),
                AppLink.Destination.Note("n1"),
                AppLink.Destination.Notes,
                AppLink.Destination.JournalDay("2099-03-02"),
                AppLink.Destination.JournalToday
            )
        for (destination in firstWave) {
            assertEquals(AppLinkRouteResult.Routed, AppLink(destination).route(shell))
        }
        today = "2099-06-16"
        val secondWave =
            listOf(
                AppLink.Destination.JournalToday,
                AppLink.Destination.InboxItem("i1"),
                AppLink.Destination.Inbox,
                AppLink.Destination.Calendar("2099-06-15", "ev1"),
                AppLink.Destination.Tasks(TasksTarget.Current),
                AppLink.Destination.Tasks(TasksTarget.Tab(TasksTabName.TOMORROW)),
                AppLink.Destination.Tasks(TasksTarget.Filter("f1")),
                AppLink.Destination.Search,
                AppLink.Destination.Capture(CaptureKindName.INBOX),
                AppLink.Destination.NewTask,
                AppLink.Destination.NewNote
            )
        secondWave.forEach { assertEquals(AppLinkRouteResult.Routed, AppLink(it).route(shell)) }

        val expected =
            listOf(
                "task:t1", "project:p1", "note:n1", "notes", "journal:2099-03-02",
                "journal:2099-06-15", "journal:2099-06-16", "inboxItem:i1", "inbox",
                "calendar:2099-06-15:ev1", "tasks:current", "tasks:tab:tomorrow",
                "tasks:filter:f1", "search", "capture:inbox", "newTask", "newNote"
            )
        assertEquals(expected, log.filter { it != "prepare" })
        assertTrue(AppLink(AppLink.Destination.Search).waitsForVaultReady)
        assertTrue(AppLink(AppLink.Destination.NewNote).waitsForVaultReady)
        assertTrue(AppLink(AppLink.Destination.Capture(null)).waitsForVaultReady)
        assertFalse(AppLink(AppLink.Destination.Note("n1")).waitsForVaultReady)
    }

    @Test
    fun rejectsWrongVaultDisabledModulesUnwritableAndUnwiredTargetsWithoutPreparingNavigation() {
        var prepared = 0
        val logs = ArrayList<String>()
        val shell =
            AppLinkShell(
                openVaultId = "v-1",
                isShown = { it == VaultTab.NOTES || it == VaultTab.MORE },
                today = { "2099-06-15" },
                prepareForNavigation = { prepared += 1 },
                log = Log.capturing { _, msg -> logs.add(msg) }
            )

        val expectedRefusals: List<Pair<AppLink, LinkMissing>> =
            listOf(
                AppLink(AppLink.Destination.Task("t1"), "v-2") to LinkMissing.OtherVault(ContinuationKind.TASK),
                AppLink(AppLink.Destination.Note("n1"), "v-2") to LinkMissing.OtherVault(ContinuationKind.NOTE),
                AppLink(AppLink.Destination.JournalToday, "v-2") to LinkMissing.OtherVault(ContinuationKind.JOURNAL),
                AppLink(AppLink.Destination.Project("p1"), "v-2") to
                    LinkMissing.OtherVaultDestination(AppLinkMissingKind.PROJECT),
                AppLink(AppLink.Destination.InboxItem("i1"), "v-2") to
                    LinkMissing.OtherVaultDestination(AppLinkMissingKind.INBOX),
                AppLink(AppLink.Destination.Calendar("2099-06-15", "ev1"), "v-2") to
                    LinkMissing.OtherVaultDestination(AppLinkMissingKind.CALENDAR),
                AppLink(AppLink.Destination.Calendar("2099-06-15", null), "v-2") to
                    LinkMissing.OtherVaultDestination(AppLinkMissingKind.VAULT),
                AppLink(AppLink.Destination.Task("t1")) to LinkMissing.PageOff(VaultTab.TASKS),
                AppLink(AppLink.Destination.JournalToday) to LinkMissing.PageOff(VaultTab.JOURNAL),
                AppLink(AppLink.Destination.Inbox) to LinkMissing.PageOff(VaultTab.INBOX),
                AppLink(AppLink.Destination.Calendar(null, null)) to LinkMissing.PageOff(VaultTab.CALENDAR),
                AppLink(AppLink.Destination.Capture(CaptureKindName.TASK)) to LinkMissing.PageOff(VaultTab.TASKS),
                AppLink(AppLink.Destination.Capture(CaptureKindName.NOTE)) to
                    LinkMissing.WriteUnavailable(AppLinkWriteKind.CAPTURE),
                AppLink(AppLink.Destination.NewNote) to LinkMissing.WriteUnavailable(AppLinkWriteKind.NEW_NOTE)
            )
        for ((link, missing) in expectedRefusals) {
            assertEquals(AppLinkRouteResult.Refused(missing), link.route(shell))
        }

        // Unwired destination (Search before Step 41) returns Unwired and never prepares navigation.
        assertEquals(AppLinkRouteResult.Unwired, AppLink(AppLink.Destination.Search).route(shell))
        assertTrue(logs.contains("no page can open this yet"))
        assertEquals(0, prepared)
    }
}

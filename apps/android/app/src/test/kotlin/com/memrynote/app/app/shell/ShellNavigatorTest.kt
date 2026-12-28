package com.memrynote.app.app.shell

import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.links.TasksTabName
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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.Serializable
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.plus
import kotlinx.serialization.modules.polymorphic
import kotlinx.serialization.modules.subclass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class ShellNavigatorTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Serializable
    private data class DetailRoute(val id: String, override val hidesNavigationBar: Boolean = false) : ShellRoute

    private val testJson =
        ShellRoutes.jsonWith(
            ShellRoutes.module +
                SerializersModule {
                    polymorphic(ShellRoute::class) {
                        subclass(DetailRoute::class)
                    }
                }
        )

    private class MemoryQueueStorage : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private suspend fun TestScope.makeTelemetry(dispatcher: TestDispatcher): Telemetry {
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
        return telemetry
    }

    @Test
    fun restoresValidTabAndStacksFallsBackOnHiddenOrUnreadableAndTracksInitialView() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val snapshot = LaunchSnapshot(prefs)
        snapshot.vaultOpened("v-1")
        snapshot.setTab("journal")
        snapshot.setStack(
            "journal",
            ShellRoutes.encodeStack(listOf(PageRoot(VaultTab.JOURNAL), DetailRoute("2026-09-24")), testJson)
        )
        snapshot.setStack("tasks", """[{"type":"com.memrynote.UnknownRoute"}]""")

        val logs = ArrayList<String>()
        val telemetry = makeTelemetry(dispatcher)
        val layout =
            MutableStateFlow(
                VaultTabLayout.compact(emptyList()) { it != VaultTab.HOME }
            )
        val nav =
            ShellNavigator(
                snapshot = snapshot,
                contributions = ShellContributions(),
                layout = layout,
                isShown = { it != VaultTab.HOME },
                telemetry = telemetry,
                scope = backgroundScope,
                routesJson = testJson,
                log = Log.capturing { _, message -> logs.add(message) }
            )
        runCurrent()

        assertEquals(VaultTab.JOURNAL, nav.selected.value)
        assertEquals(2, nav.stack(VaultTab.JOURNAL).size)
        assertEquals(DetailRoute("2026-09-24"), nav.stack(VaultTab.JOURNAL).last().route)
        assertEquals(listOf(PageRoot(VaultTab.TASKS)), nav.stack(VaultTab.TASKS).map { it.route })
        assertTrue(logs.contains("a saved stack could not be read, so the page starts at its root"))

        val viewed = telemetry.pending().filter { it.name == TelemetryEventName.PAGE_VIEWED }
        assertEquals(1, viewed.size)
        assertEquals(TelemetrySurface.JOURNAL, viewed.first().surface)

        // Hidden saved tab (e.g. HOME or turned-off module) falls back safely to NOTES.
        snapshot.setTab("home")
        val fallbackNav =
            ShellNavigator(
                snapshot = snapshot,
                contributions = ShellContributions(),
                layout = layout,
                isShown = { it != VaultTab.HOME && it != VaultTab.JOURNAL },
                telemetry = telemetry,
                scope = backgroundScope,
                routesJson = testJson,
                log = Log.capturing { _, _ -> }
            )
        assertEquals(VaultTab.NOTES, fallbackNav.selected.value)
    }

    @Test
    fun persistsMutationsHandlesBackOrderSecondTapResetAndShownForHiddenModule() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val snapshot = LaunchSnapshot(prefs)
        snapshot.vaultOpened("v-1")
        val telemetry = makeTelemetry(dispatcher)
        val layout = MutableStateFlow(VaultTabLayout.compact(emptyList()) { it != VaultTab.HOME })

        val nav =
            ShellNavigator(
                snapshot = snapshot,
                contributions = ShellContributions(),
                layout = layout,
                isShown = { it != VaultTab.HOME },
                telemetry = telemetry,
                scope = backgroundScope,
                routesJson = testJson
            )

        assertFalse(nav.back())

        nav.select(VaultTab.TASKS)
        nav.push(DetailRoute("t-1"))
        nav.push(DetailRoute("t-2"))
        assertEquals(3, nav.stack(VaultTab.TASKS).size)
        assertEquals("tasks", snapshot.tab)
        assertEquals(
            listOf(PageRoot(VaultTab.TASKS), DetailRoute("t-1"), DetailRoute("t-2")),
            ShellRoutes.decodeStack(snapshot.stack("tasks").orEmpty(), testJson)
        )

        // Modal back pops modal before tab stack.
        nav.present(DetailRoute("search-modal"))
        assertTrue(nav.navigationBarHidden.value)
        assertTrue(nav.back())
        assertTrue(nav.modal.isEmpty())
        assertFalse(nav.navigationBarHidden.value)

        // Back pops tab stack, then returns to Notes, then returns false.
        assertTrue(nav.back())
        assertEquals(2, nav.stack(VaultTab.TASKS).size)
        nav.tapBarTab(VaultTab.TASKS)
        assertEquals(1, nav.stack(VaultTab.TASKS).size)
        assertTrue(nav.back())
        assertEquals(VaultTab.NOTES, nav.selected.value)
        assertFalse(nav.back())

        // Turning off the currently selected module shows Settings under Menu while keeping its stack.
        nav.select(VaultTab.JOURNAL)
        nav.push(DetailRoute("2026-09-24"))
        layout.value = VaultTabLayout.compact(emptyList()) { it != VaultTab.HOME && it != VaultTab.JOURNAL }
        runCurrent()
        assertEquals(VaultTab.MORE, nav.shown.value)
        assertEquals(2, nav.stack(VaultTab.JOURNAL).size)
    }

    @Test
    fun handlesOpenersNavBarHidingAndTasksLinkRequests() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val prefs = DevicePrefs.create(StoragePaths(tempFolder.newFolder("no_backup")), backgroundScope, dispatcher)
        prefs.loaded.await()
        val snapshot = LaunchSnapshot(prefs)
        snapshot.vaultOpened("v-1")
        val telemetry = makeTelemetry(dispatcher)
        val logs = ArrayList<String>()
        val layout = MutableStateFlow(VaultTabLayout.compact(emptyList()) { it != VaultTab.HOME })

        val nav =
            ShellNavigator(
                snapshot = snapshot,
                contributions = ShellContributions(),
                layout = layout,
                isShown = { it != VaultTab.HOME },
                telemetry = telemetry,
                scope = backgroundScope,
                routesJson = testJson,
                log = Log.capturing { _, msg -> logs.add(msg) }
            )

        // Absent opener logs and changes nothing.
        assertFalse(nav.canOpen(ShellDestination.NOTE))
        nav.openNote("n-1")
        assertTrue(logs.contains("no page can open this yet"))

        var openedNoteId: String? = null
        nav.register(ShellDestination.NOTE) { id ->
            openedNoteId = id
            nav.select(VaultTab.NOTES)
            nav.reset(VaultTab.NOTES, listOf(DetailRoute(id, hidesNavigationBar = true)))
        }
        nav.present(DetailRoute("search"))
        nav.openNote("n-42")
        assertEquals("n-42", openedNoteId)
        assertTrue(nav.modal.isEmpty())
        assertTrue(nav.navigationBarHidden.value)

        // Owner-held bar hide survives popping back to root until released.
        val owner = Any()
        nav.hideNavigationBar(owner, true)
        assertTrue(nav.back())
        assertTrue(nav.navigationBarHidden.value)
        nav.hideNavigationBar(owner, false)
        assertFalse(nav.navigationBarHidden.value)

        // One-shot Tasks tab/filter requests clear when leaving Tasks.
        nav.openTasksTab(TasksTabName.TOMORROW)
        assertEquals(TasksTabName.TOMORROW, nav.requestedTasksTab.value)
        nav.select(VaultTab.NOTES)
        assertNull(nav.takeTasksTabRequest())

        nav.openTasksFilter("flt-1")
        assertEquals("flt-1", nav.takeTasksFilterRequest())
        assertNull(nav.takeTasksFilterRequest())
    }
}

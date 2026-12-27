package com.memrynote.app.features.shell

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.links.AppLink
import com.memrynote.app.app.links.AppLinks
import com.memrynote.app.app.shell.PageLimitation
import com.memrynote.app.app.shell.ShellContributions
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.ShellRoute
import com.memrynote.app.app.shell.ShellRoutes
import com.memrynote.app.app.shell.VaultShellContent
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.app.shell.VaultTabLayout
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.settings.AppFeature
import com.memrynote.app.seams.StoragePaths
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.plus
import kotlinx.serialization.modules.polymorphic
import kotlinx.serialization.modules.subclass
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VaultShellUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var scope: CoroutineScope? = null

    @Serializable
    private data class TestDetailRoute(val id: String, override val hidesNavigationBar: Boolean = false) : ShellRoute

    @Serializable
    private data object TestSearchRoute : ShellRoute {
        override val hidesNavigationBar: Boolean = true
    }

    private val testJson =
        ShellRoutes.jsonWith(
            ShellRoutes.module +
                SerializersModule {
                    polymorphic(ShellRoute::class) {
                        subclass(TestDetailRoute::class)
                        subclass(TestSearchRoute::class)
                    }
                }
        )

    private class NoopTelemetryStorage : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class ShellHarness(
        val scope: CoroutineScope,
        val enabled: MutableStateFlow<Set<AppFeature>>,
        val layout: MutableStateFlow<VaultTabLayout>,
        val contributions: ShellContributions,
        val navigator: ShellNavigator,
        val appLinks: AppLinks,
        val vaultReady: MutableStateFlow<Boolean>
    )

    private fun createHarness(
        enabledFeatures: Set<AppFeature> = AppFeature.entries.toSet(),
        vaultReadyInitial: Boolean = true,
        configure: (ShellContributions) -> Unit = {}
    ): ShellHarness {
        val harnessScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        scope = harnessScope
        val dir = File(compose.activity.cacheDir, "shell-ui-test-${System.nanoTime()}").apply { mkdirs() }
        val prefs = DevicePrefs.create(StoragePaths(dir), harnessScope)
        val snapshot = LaunchSnapshot(prefs).apply { vaultOpened("vault-1") }
        val telemetry =
            Telemetry(
                store = NoopTelemetryStorage(),
                scope = harnessScope,
                log = Log.capturing { _, _ -> }
            )
        val enabled = MutableStateFlow(enabledFeatures)
        val layout =
            MutableStateFlow(
                VaultTabLayout.compact(emptyList()) { tab -> tab.isShown(enabledFeatures) }
            )
        val contributions =
            ShellContributions().apply {
                entries {
                    entry<TestDetailRoute> { route ->
                        Column(modifier = Modifier.fillMaxSize().testTag("test.detail.${route.id}")) {
                            Text(text = "Detail ${route.id}")
                        }
                    }
                    entry<TestSearchRoute> {
                        Column(modifier = Modifier.fillMaxSize().testTag("test.search")) {
                            Text(text = "Search modal")
                        }
                    }
                }
                configure(this)
            }
        val navigator =
            ShellNavigator(
                snapshot = snapshot,
                contributions = contributions,
                layout = layout,
                isShown = { tab -> tab.isShown(enabled.value) },
                telemetry = telemetry,
                scope = harnessScope,
                routesJson = testJson
            )
        val appLinks = AppLinks(telemetry = telemetry)
        return ShellHarness(
            scope = harnessScope,
            enabled = enabled,
            layout = layout,
            contributions = contributions,
            navigator = navigator,
            appLinks = appLinks,
            vaultReady = MutableStateFlow(vaultReadyInitial)
        )
    }

    @After
    fun tearDown() {
        scope?.cancel()
        scope = null
    }

    @Test
    fun showsNotesFirstBarMenuWithoutSettingsFlashAndNotesToolbarRules() {
        var settingsComposed = false
        var switchVaultClicks = 0
        var quickCaptureClicks = 0
        val harness =
            createHarness { contributions ->
                contributions.root(VaultTab.MORE) {
                    DisposableEffect(Unit) {
                        settingsComposed = true
                        onDispose {}
                    }
                    PageLimitation(tab = VaultTab.MORE)
                }
                contributions.quickCapture = { quickCaptureClicks += 1 }
            }

        compose.setContent {
            MemryTheme {
                VaultShellContent(
                    vaultId = "vault-1",
                    navigator = harness.navigator,
                    contributions = harness.contributions,
                    layout = harness.layout,
                    appLinks = harness.appLinks,
                    vaultReady = harness.vaultReady,
                    isShown = { it.isShown(harness.enabled.value) },
                    onReleaseScreenStores = {},
                    deviceNoun = "device",
                    switchVault = { switchVaultClicks += 1 }
                )
            }
        }

        // Default bar: Notes, Tasks, Journal, Inbox, Menu; no Home, no Calendar in bar.
        compose.onNodeWithTag("shell.tab.notes").assertIsDisplayed().assertIsSelected()
        compose.onNodeWithTag("shell.tab.tasks").assertIsDisplayed()
        compose.onNodeWithTag("shell.tab.journal").assertIsDisplayed()
        compose.onNodeWithTag("shell.tab.inbox").assertIsDisplayed()
        compose.onNodeWithTag("shell.tab.more").assertIsDisplayed()
        assertTrue(compose.onAllNodesWithTag("shell.tab.home").fetchSemanticsNodes().isEmpty())
        assertTrue(compose.onAllNodesWithTag("shell.tab.calendar").fetchSemanticsNodes().isEmpty())

        // Notes toolbar carries Switch vault and Quick Capture when available.
        compose.onNodeWithTag("shell.switchVault").assertIsDisplayed().performClick()
        compose.onNodeWithTag("capture.open").assertIsDisplayed().performClick()
        assertEquals(1, switchVaultClicks)
        assertEquals(1, quickCaptureClicks)

        // Tapping Menu opens MenuSheet with Calendar + Settings, without flashing Settings.
        compose.onNodeWithTag("shell.tab.more").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("shell.menuSheet").assertIsDisplayed()
        compose.onNodeWithTag("menu.calendar").assertIsDisplayed()
        compose.onNodeWithTag("menu.settings").assertIsDisplayed()
        assertFalse("Opening Menu must never flash Settings", settingsComposed)

        // Picking Calendar routes straight to Calendar under Menu without ever composing Settings.
        compose.onNodeWithTag("menu.calendar").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("shell.page.calendar").assertIsDisplayed()
        compose.onNodeWithTag("shell.tab.more").assertIsSelected()
        assertFalse("Picking an overflow page must not flash Settings", settingsComposed)

        // Picking Settings from Menu opens Settings.
        compose.onNodeWithTag("shell.tab.more").performClick()
        compose.onNodeWithTag("menu.settings").performClick()
        compose.waitForIdle()
        assertTrue(settingsComposed)
        compose.onNodeWithTag("shell.page.more").assertIsDisplayed()
    }

    @Test
    fun hidesUnwiredQuickCaptureAndSingleVaultSwitchReflowsOnModuleToggleAndHandlesBackAndBarVisibility() {
        val harness = createHarness()
        val barHideOwner = Any()

        compose.setContent {
            MemryTheme {
                VaultShellContent(
                    vaultId = "vault-1",
                    navigator = harness.navigator,
                    contributions = harness.contributions,
                    layout = harness.layout,
                    appLinks = harness.appLinks,
                    vaultReady = harness.vaultReady,
                    isShown = { it.isShown(harness.enabled.value) },
                    onReleaseScreenStores = {},
                    deviceNoun = "device",
                    switchVault = null
                )
            }
        }

        // Single vault + unwired capture advertise no dead toolbar controls.
        assertTrue(compose.onAllNodesWithTag("shell.switchVault").fetchSemanticsNodes().isEmpty())
        assertTrue(compose.onAllNodesWithTag("capture.open").fetchSemanticsNodes().isEmpty())

        // Turn Journal off: Calendar moves into bar, Journal disappears.
        compose.runOnIdle {
            val next = AppFeature.entries.toSet() - AppFeature.JOURNAL
            harness.enabled.value = next
            harness.layout.value = VaultTabLayout.compact(emptyList()) { it.isShown(next) }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("shell.tab.calendar").assertIsDisplayed()
        assertTrue(compose.onAllNodesWithTag("shell.tab.journal").fetchSemanticsNodes().isEmpty())

        // Navigate to Tasks, push a route that hides the bar, pop via Back, then Back returns to Notes.
        compose.onNodeWithTag("shell.tab.tasks").performClick()
        compose.runOnIdle { harness.navigator.push(TestDetailRoute("t-1", hidesNavigationBar = true)) }
        compose.waitForIdle()
        compose.onNodeWithTag("test.detail.t-1").assertIsDisplayed()
        assertTrue(compose.onAllNodesWithTag("shell.bottomBar").fetchSemanticsNodes().isEmpty())

        compose.runOnIdle { assertTrue(harness.navigator.back()) }
        compose.waitForIdle()
        compose.onNodeWithTag("shell.bottomBar").assertIsDisplayed()

        // Owner-held bar hide hides bar until released.
        compose.runOnIdle { harness.navigator.hideNavigationBar(barHideOwner, true) }
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("shell.bottomBar").fetchSemanticsNodes().isEmpty())
        compose.runOnIdle { harness.navigator.hideNavigationBar(barHideOwner, false) }
        compose.waitForIdle()
        compose.onNodeWithTag("shell.bottomBar").assertIsDisplayed()

        // Back from Tasks' first route returns to Notes.
        compose.runOnIdle { assertTrue(harness.navigator.back()) }
        compose.waitForIdle()
        compose.onNodeWithTag("shell.tab.notes").assertIsSelected()
    }

    @Test
    fun consumesColdNewNoteAndSearchAfterReadinessAndRefusesWrongVaultWithoutDismissingMenu() {
        var newNoteCount = 0
        val harness =
            createHarness(vaultReadyInitial = false) { contributions ->
                contributions.newNote = { newNoteCount += 1 }
                contributions.search = { TestSearchRoute }
            }
        // Cold new-note request arrives before vault readiness.
        harness.appLinks.request(AppLink(AppLink.Destination.NewNote))

        compose.setContent {
            MemryTheme {
                VaultShellContent(
                    vaultId = "vault-1",
                    navigator = harness.navigator,
                    contributions = harness.contributions,
                    layout = harness.layout,
                    appLinks = harness.appLinks,
                    vaultReady = harness.vaultReady,
                    isShown = { it.isShown(harness.enabled.value) },
                    onReleaseScreenStores = {},
                    deviceNoun = "device"
                )
            }
        }

        compose.waitForIdle()
        assertEquals(0, newNoteCount)

        // Becoming ready consumes the cold request once.
        compose.runOnIdle { harness.vaultReady.value = true }
        compose.waitForIdle()
        assertEquals(1, newNoteCount)

        // Warm search request presents the Search modal.
        compose.runOnIdle { harness.appLinks.request(AppLink(AppLink.Destination.Search)) }
        compose.waitForIdle()
        compose.onNodeWithTag("test.search").assertIsDisplayed()
        compose.runOnIdle { harness.navigator.dismiss() }
        compose.waitForIdle()

        // Open Menu sheet, then receive a wrong-vault link: Menu stays open and tab does not change.
        compose.onNodeWithTag("shell.tab.more").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("shell.menuSheet").assertIsDisplayed()

        compose.runOnIdle {
            harness.appLinks.request(AppLink(AppLink.Destination.Task("t-9"), vaultId = "other-vault"))
        }
        compose.waitForIdle()
        compose.onNodeWithTag("shell.menuSheet").assertIsDisplayed()
        assertEquals(VaultTab.NOTES, harness.navigator.selected.value)

        // Dismiss Menu by picking Notes via Menu's scrim/dismiss (or tapping Calendar); here pick Calendar
        // and verify LinkMissingSheet presents afterward.
        compose.onNodeWithTag("menu.calendar").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("link.missing").assertIsDisplayed()
        compose.onNodeWithText("This task is not in this vault").assertIsDisplayed()
        compose.onNodeWithTag("link.missing.done").performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("link.missing").fetchSemanticsNodes().isEmpty())
    }
}

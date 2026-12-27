package com.memrynote.app.features.shell

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.app.AppRootFrame
import com.memrynote.app.app.LaunchSnapshot
import com.memrynote.app.app.LocalScreenStoreOwner
import com.memrynote.app.app.ScreenStores
import com.memrynote.app.app.SecureStoreAvailability
import com.memrynote.app.app.ShellState
import com.memrynote.app.app.links.AppLinks
import com.memrynote.app.app.shell.ShellContributions
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.ShellRoute
import com.memrynote.app.app.shell.ShellRoutes
import com.memrynote.app.app.shell.VaultShellContent
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.app.shell.VaultTabLayout
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.DevicePrefs
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.settings.AppFeature
import com.memrynote.app.seams.StoragePaths
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.plus
import kotlinx.serialization.modules.polymorphic
import kotlinx.serialization.modules.subclass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ShellRecreationAndNoticeUiTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Serializable
    private data class OwnedRoute(val id: String) : ShellRoute

    private class TrackedScreenStore : AutoCloseable {
        var closedCount: Int = 0
            private set

        override fun close() {
            closedCount += 1
        }
    }

    private class NoopTelemetryStorage : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class RecreationFixture(
        val scope: CoroutineScope,
        val screenStores: ScreenStores,
        val createdStores: MutableList<TrackedScreenStore>,
        val contributions: ShellContributions,
        val layout: MutableStateFlow<VaultTabLayout>,
        val navigator: ShellNavigator,
        val appLinks: AppLinks,
        val vaultReady: MutableStateFlow<Boolean>
    ) {
        fun mount(activity: ComponentActivity) {
            activity.setContent {
                MemryTheme {
                    VaultShellContent(
                        vaultId = "vault-1",
                        navigator = navigator,
                        contributions = contributions,
                        layout = layout,
                        appLinks = appLinks,
                        vaultReady = vaultReady,
                        isShown = { it.isShown(AppFeature.entries.toSet()) },
                        onReleaseScreenStores = screenStores::release,
                        deviceNoun = "device"
                    )
                }
            }
        }
    }

    private fun createRecreationFixture(): RecreationFixture {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val dir = File(context.cacheDir, "shell-recreate-${System.nanoTime()}").apply { mkdirs() }
        val prefs = DevicePrefs.create(StoragePaths(dir), scope)
        val snapshot = LaunchSnapshot(prefs).apply { vaultOpened("vault-1") }
        val telemetry = Telemetry(store = NoopTelemetryStorage(), scope = scope, log = Log.capturing { _, _ -> })
        val screenStores = ScreenStores()
        val createdStores = ArrayList<TrackedScreenStore>()
        val routesJson =
            ShellRoutes.jsonWith(
                ShellRoutes.module +
                    SerializersModule { polymorphic(ShellRoute::class) { subclass(OwnedRoute::class) } }
            )
        val contributions =
            ShellContributions().apply {
                entries {
                    entry<OwnedRoute> { route ->
                        val owner = LocalScreenStoreOwner.current
                        val store =
                            remember(owner, route.id) {
                                screenStores.get(owner, "owned:${route.id}") {
                                    TrackedScreenStore().also { createdStores.add(it) }
                                }
                            }
                        Text(
                            text = "Owned ${route.id} closed=${store.closedCount}",
                            modifier = Modifier.testTag("owned.route.${route.id}")
                        )
                    }
                }
            }
        val layout = MutableStateFlow(VaultTabLayout.compact(emptyList()) { it != VaultTab.HOME })
        val navigator =
            ShellNavigator(
                snapshot = snapshot,
                contributions = contributions,
                layout = layout,
                isShown = { it != VaultTab.HOME },
                telemetry = telemetry,
                scope = scope,
                routesJson = routesJson
            )
        return RecreationFixture(
            scope = scope,
            screenStores = screenStores,
            createdStores = createdStores,
            contributions = contributions,
            layout = layout,
            navigator = navigator,
            appLinks = AppLinks(telemetry = telemetry),
            vaultReady = MutableStateFlow(true)
        )
    }

    @Test
    fun pushedRouteAndScreenStoreSurviveRecreateAndStoreClosesOnPop() {
        val fixture = createRecreationFixture()
        try {
            ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
                scenario.onActivity { fixture.mount(it) }
                compose.waitForIdle()

                scenario.onActivity { fixture.navigator.push(OwnedRoute("r-1")) }
                compose.waitForIdle()
                compose.onNodeWithTag("owned.route.r-1").assertIsDisplayed()
                assertEquals(1, fixture.createdStores.size)
                assertEquals(0, fixture.createdStores.first().closedCount)

                // Recreate simulates configuration change / rotation: route and store survive intact.
                scenario.recreate()
                scenario.onActivity { fixture.mount(it) }
                compose.waitForIdle()
                compose.onNodeWithTag("owned.route.r-1").assertIsDisplayed()
                assertEquals(1, fixture.createdStores.size)
                assertEquals(0, fixture.createdStores.first().closedCount)

                // Popping the route releases and closes its screen store.
                scenario.onActivity { assertTrue(fixture.navigator.back()) }
                compose.waitForIdle()
                assertEquals(1, fixture.createdStores.first().closedCount)
            }
        } finally {
            fixture.screenStores.close()
            fixture.scope.cancel()
        }
    }

    @Test
    fun appRootDrawsLockedSecureStoreNoticeAboveContentAndPushesContentDown() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val mapping = ErrorMapping(AndroidErrorStrings(context), ThisDevice(context))
        var locked = false
        val shellState =
            ShellState(
                probe = { if (locked) SecureStoreAvailability.LOCKED else SecureStoreAvailability.READABLE },
                mapping = mapping,
                probeDispatcher = Dispatchers.Unconfined
            )
        val consumer = scope.launch { shellState.consume() }

        try {
            ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
                scenario.onActivity { activity ->
                    activity.setContent {
                        val notice by shellState.secureStoreNotice.collectAsStateWithLifecycle()
                        MemryTheme {
                            AppRootFrame(secureStoreNotice = notice) {
                                Box(
                                    modifier =
                                        Modifier
                                            .fillMaxSize()
                                            .background(Tokens.Canvas.background.color)
                                            .testTag("root.testContent")
                                )
                            }
                        }
                    }
                }
                compose.waitForIdle()
                val unlockedTop = compose.onNodeWithTag("root.testContent").getUnclippedBoundsInRoot().top

                locked = true
                shellState.foregrounded()
                compose.waitUntil(timeoutMillis = 5_000L) {
                    shellState.secureStoreNotice.value != null
                }
                compose.waitForIdle()

                compose.onNodeWithTag("root.secureStoreNotice").assertIsDisplayed()
                val noticeBounds = compose.onNodeWithTag("root.secureStoreNotice").getUnclippedBoundsInRoot()
                val lockedTop = compose.onNodeWithTag("root.testContent").getUnclippedBoundsInRoot().top
                assertTrue(
                    "Expected content top ($lockedTop) to sit at or below notice bottom (${noticeBounds.bottom})",
                    lockedTop >= noticeBounds.bottom
                )
                assertTrue(
                    "Expected content top ($lockedTop) to move down from unlocked top ($unlockedTop)",
                    lockedTop > unlockedTop
                )
            }
        } finally {
            shellState.finish()
            consumer.cancel()
            scope.cancel()
        }
    }
}

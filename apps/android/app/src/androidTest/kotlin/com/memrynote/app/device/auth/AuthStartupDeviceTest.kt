package com.memrynote.app.device.auth

import android.content.Context
import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.BuildConfig
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.features.auth.AuthComposition
import com.memrynote.app.features.auth.AuthPhase
import com.memrynote.app.features.auth.AuthStartup
import com.memrynote.app.features.auth.ShellErrors
import com.memrynote.app.features.auth.SyncEnvironment
import com.memrynote.app.features.auth.SyncEnvironmentChoice
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.AuthState
import com.memrynote.core.SecureStoreKey
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AuthStartupDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun emptyStoreRestoresSignedOutWithZeroRequestsAndUnreadableStorePublishesUnavailable() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val box = KeystoreSecretBox("test.auth-startup.${UUID.randomUUID()}")
        val files = AtomicSecretFiles(scratch.root)
        val userUnlocked: () -> Boolean = {
            context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: false
        }
        val secureStore = KeystoreSecureStore(CoreEventEmitter { }, box, files, userUnlocked)
        val server = MockWebServer()
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

        try {
            val startup = buildStartup(context, secureStore, scope)
            startup.begin()
            val ready = startup.phase.value as AuthPhase.Ready
            assertEquals(AuthState.SignedOut, ready.signIn.state.value)
            assertEquals(0, server.requestCount)
            startup.coreSession?.close()

            secureStore.set(SecureStoreKey.REFRESH_TOKEN, "refresh-token-bytes".toByteArray())
            box.destroy()

            val brokenStartup = buildStartup(context, secureStore, scope)
            brokenStartup.begin()
            val unavailable = brokenStartup.phase.value
            assertTrue("expected Unavailable, got $unavailable", unavailable is AuthPhase.Unavailable)
            assertEquals(ErrorCode("secureStore.failed"), (unavailable as AuthPhase.Unavailable).error.code)
            assertEquals(0, server.requestCount)
            brokenStartup.coreSession?.close()
        } finally {
            scope.cancel()
            server.close()
            box.destroy()
        }
    }

    private fun buildStartup(context: Context, secureStore: KeystoreSecureStore, scope: CoroutineScope): AuthStartup {
        val transport = OkHttpTransport(emitter = CoreEventEmitter { })
        val thisDevice = ThisDevice(context)
        val strings = AndroidErrorStrings(context)
        return AuthStartup(
            resolveEnvironment = { SyncEnvironmentChoice.Resolved(SyncEnvironment.LOCAL) },
            buildDevice = { AuthComposition.device(BuildConfig.VERSION_NAME, thisDevice) },
            buildGraph = { _, device ->
                AuthComposition.makeGraph(
                    env = SyncEnvironment.LOCAL,
                    device = device,
                    transport = transport,
                    secureStore = secureStore,
                    signOutMarker = null
                )
            },
            executor = CoreExecutor(threadName = "device-test-auth-startup"),
            errorMapping = ErrorMapping(strings, thisDevice),
            shellErrors = ShellErrors(strings),
            telemetry = Telemetry(store = MemoryQueue(), scope = scope),
            scope = scope,
            deviceNoun = thisDevice.noun,
            google = { null }
        )
    }
}

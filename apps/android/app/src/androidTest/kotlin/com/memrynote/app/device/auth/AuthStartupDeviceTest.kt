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
import com.memrynote.app.features.auth.PrivateServer
import com.memrynote.app.features.auth.ShellErrors
import com.memrynote.app.features.auth.SyncEnvironment
import com.memrynote.app.features.auth.SyncEnvironmentResolver
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.AuthState
import com.memrynote.core.PrivateSessionStore
import com.memrynote.core.SecureStoreKey
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
            Unit
        } finally {
            scope.cancel()
            server.close()
            box.destroy()
        }
    }

    @Test
    fun confirmedSelectionSurvivesReconstructionAndDoesNotFallThroughToCloud() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val cloudBox = KeystoreSecretBox("test.cloud.${UUID.randomUUID()}")
        val alias = "test.private.${UUID.randomUUID()}"
        val files = AtomicSecretFiles(File(scratch.root, "secrets"))
        val cloud = KeystoreSecureStore(CoreEventEmitter { }, cloudBox, files) { true }
        var unlocked = true
        fun entries() = KeystoreSecureStore(CoreEventEmitter { }, KeystoreSecretBox(alias), files) { unlocked }
            .privateEntries
        try {
            PrivateOrigins().use { origins ->
                fun launch() = buildStartup(context, cloud, scope, entries(), origins)
                val startup = launch()
                startup.begin()
                assertTrue(startup.phase.value is AuthPhase.Ready)
                val a = origins.first
                repeat(3) { origins.identity(a) }
                val probe = startup.probe(startup.propose(origins.origin(a)))
                startup.confirm(probe, origins.instance)
                assertEquals(2, a.requestCount)
                cloud.clear()
                val grants = seedGrants(entries(), origins)
                val restarted = launch()
                restarted.begin()
                val phase = restarted.phase.value as AuthPhase.Private
                assertEquals(origins.origin(a), phase.server.origin)
                assertEquals(AuthState.Registered, phase.account?.state)
                assertEquals(0, origins.second.requestCount)
                assertEquals(3, a.requestCount)
                unlocked = false
                val locked = launch()
                locked.begin()
                assertTrue(locked.phase.value is AuthPhase.Unavailable)
                unlocked = true
                a.enqueue(MockResponse.Builder().code(503).build())
                val offline = launch()
                offline.begin()
                assertTrue((offline.phase.value as AuthPhase.Private).account == null)
                val refresh = switchDuringRefresh(phase, origins, restarted)
                val b = origins.second
                val other = launch()
                other.begin()
                assertEquals(origins.origin(b), (other.phase.value as AuthPhase.Private).server.origin)
                assertEquals(AuthState.SignedOut, (other.phase.value as AuthPhase.Private).account?.state)
                assertTrue(refresh.await().isFailure)
                assertNull(entries().read("$grants/refresh-token"))
                assertNull(entries().read("$grants/access-token"))
                assertEquals(8, a.requestCount)
                assertEquals(3, b.requestCount)
                entries().remove("private-sync.selection")
                val missing = launch()
                missing.begin()
                assertTrue(missing.phase.value is AuthPhase.Unavailable)
            }
        } finally {
            scope.cancel()
            cloudBox.destroy()
            KeystoreSecretBox(alias).destroy()
        }
    }

    private suspend fun CoroutineScope.switchDuringRefresh(
        phase: AuthPhase.Private,
        origins: PrivateOrigins,
        restarted: AuthStartup
    ): kotlinx.coroutines.Deferred<Result<AuthState>> {
        val a = origins.first
        val refresh = async(Dispatchers.IO) {
            runCatching { CoreExecutor().await { checkNotNull(phase.account).session.refresh() } }
        }
        repeat(4) { assertEquals("/auth/instance", a.takeRequest(5, TimeUnit.SECONDS)?.url?.encodedPath) }
        origins.identity(a)
        val body = """{"accessToken":"next-access","refreshToken":"next-refresh","expiresIn":900}"""
        a.enqueue(MockResponse.Builder().headersDelay(3, TimeUnit.SECONDS).body(body).build())
        assertEquals("/auth/instance", a.takeRequest(5, TimeUnit.SECONDS)?.url?.encodedPath)
        assertEquals("/auth/refresh", a.takeRequest(5, TimeUnit.SECONDS)?.url?.encodedPath)
        origins.identity(a)
        a.enqueue(MockResponse.Builder().code(204).build())
        restarted.disconnect()
        val b = origins.second
        repeat(3) { origins.identity(b) }
        restarted.confirm(restarted.probe(restarted.propose(origins.origin(b))), origins.instance)
        return refresh
    }

    // Seed the same persisted v1 grant contract as the Rust server_identity fixture.
    private fun seedGrants(store: PrivateSessionStore, origins: PrivateOrigins): String {
        val record = JSONObject(checkNotNull(store.read("private-sync.selection")).decodeToString())
        val pin = record.getJSONObject("selection").getJSONObject("pin")
        val generation = pin.getJSONObject("identity").getString("generation")
        val prefix = "private-sync.v1/${origins.origin(origins.first)}/${origins.instance}/$generation"
        val grants = "$prefix/${pin.getString("slot")}"
        store.write("$grants/access-token", "old-access".toByteArray())
        store.write("$grants/refresh-token", "old-refresh".toByteArray())
        return grants
    }

    private fun buildStartup(
        context: Context,
        secureStore: KeystoreSecureStore,
        scope: CoroutineScope,
        entries: PrivateSessionStore? = null,
        origins: PrivateOrigins? = null
    ): AuthStartup {
        val transport = OkHttpTransport(emitter = CoreEventEmitter { })
        val thisDevice = ThisDevice(context)
        val strings = AndroidErrorStrings(context)
        val executor = CoreExecutor(threadName = "device-test-auth-startup")
        return AuthStartup(
            resolveEnvironment = {
                SyncEnvironmentResolver.resolve(BuildConfig.MEMRY_SYNC_ENVIRONMENT, null, BuildConfig.DEBUG)
            },
            privateFactory = entries?.let { store ->
                { device -> PrivateServer(executor, store, checkNotNull(origins)::transport, device) }
            },
            buildDevice = { AuthComposition.device(BuildConfig.VERSION_NAME, thisDevice) },
            buildGraph = { env, device ->
                assertEquals(SyncEnvironment.STAGING, env)
                AuthComposition.makeGraph(
                    env = env,
                    device = device,
                    transport = transport,
                    secureStore = secureStore,
                    signOutMarker = null
                )
            },
            executor = executor,
            errorMapping = ErrorMapping(strings),
            shellErrors = ShellErrors(strings),
            telemetry = Telemetry(store = MemoryQueue(), scope = scope),
            scope = scope,
            google = { null }
        )
    }
}

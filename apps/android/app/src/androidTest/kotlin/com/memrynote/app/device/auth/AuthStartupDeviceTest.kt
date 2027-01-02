package com.memrynote.app.device.auth

import android.content.Context
import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.BuildConfig
import com.memrynote.app.MemryApplication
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
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.KeyConfirmationStorage
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.unlock.UnlockPhase
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.testing.MemorySecureStore
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.AuthState
import com.memrynote.core.HttpRequest
import com.memrynote.core.HttpResponse
import com.memrynote.core.SecureStore
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.Transport
import com.memrynote.core.TransportException
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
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
    fun emptyStoreRestoresSignedOutWithZeroRequestsAndUnreadableStorePublishesUnavailable() = runBlocking<Unit> {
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

    @Test
    fun billingFailurePublishesTheTerminalSessionOnStartupAndAfterOfflineRestore() {
        for (failure in BillingFailure.entries) {
            checkBilling(failure, offlineFirst = false)
            checkBilling(failure, offlineFirst = true)
        }
    }

    private enum class BillingFailure(val expected: AuthState) {
        EXPIRED(AuthState.SessionExpired),
        BILLING_REVOKED(AuthState.Revoked),
        REFRESH_REVOKED(AuthState.Revoked)
    }

    private fun checkBilling(failure: BillingFailure, offlineFirst: Boolean) = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val store = MemorySecureStore.withDeviceSigningKey()
        store.set(SecureStoreKey.REFRESH_TOKEN, "synthetic".toByteArray())
        store.set(SecureStoreKey.ACCESS_TOKEN, "synthetic".toByteArray())
        store.set(SecureStoreKey.MASTER_KEY, ByteArray(32))
        val transport = BillingStub(failure, offlineFirst)
        val executor = CoreExecutor()
        var now = Instant.now()
        val startup = buildStartup(context, store, scope, transport, executor) { now }
        try {
            withTimeout(45_000) {
                withContext(Dispatchers.Main) { startup.begin() }
                val session = requireNotNull(startup.coreSession)
                if (offlineFirst) {
                    val unlock = requireNotNull(startup.unlock.value)
                    unlock.phase.first { it is UnlockPhase.Vaults }
                    assertEquals(AuthState.Registered, (startup.phase.value as AuthPhase.Ready).signIn.rootState.value)
                    transport.offline = false
                    now = now.plusSeconds(60)
                    withContext(Dispatchers.Main) { startup.onForeground() }
                }
                val expected = failure.expected
                startup.phase.first { (it as? AuthPhase.Ready)?.signIn?.rootState?.value == expected }
                assertEquals(expected, executor.run { session.state() })
                assertEquals(expected, (startup.phase.value as AuthPhase.Ready).signIn.state.value)
                assertEquals(expected == AuthState.SessionExpired, store.get(SecureStoreKey.MASTER_KEY) != null)
            }
        } finally {
            scope.cancel()
            startup.coreSession?.close()
        }
    }

    private class BillingStub(val failure: BillingFailure, @Volatile var offline: Boolean) :
        Transport by OkHttpTransport(CoreEventEmitter { }) {
        override suspend fun send(request: HttpRequest): HttpResponse {
            val billing = request.url.endsWith("/auth/billing")
            val refresh = request.url.endsWith("/auth/refresh")
            if (offline || !(billing || refresh)) throw TransportException.Offline()
            val revocation = if (billing) BillingFailure.BILLING_REVOKED else BillingFailure.REFRESH_REVOKED
            if (failure == revocation) {
                return HttpResponse(403u, emptyMap(), """{"error":{"code":"AUTH_DEVICE_REVOKED"}}""".toByteArray())
            }
            return HttpResponse(401u, emptyMap(), """{"error":{"code":"AUTH_TOKEN_EXPIRED"}}""".toByteArray())
        }
    }

    private fun buildStartup(
        context: Context,
        secureStore: SecureStore,
        scope: CoroutineScope,
        transport: Transport = OkHttpTransport(emitter = CoreEventEmitter { }),
        executor: CoreExecutor = CoreExecutor(threadName = "device-test-auth-startup"),
        clock: () -> Instant = { Instant.now() }
    ): AuthStartup {
        val confirmation = object : KeyConfirmationStorage {
            override var isConfirmed = true
            override var requiresLiveCheck = false
            override var confirmedVerifier: String? = null
            override var confirmedAccountEmail: String? = null
        }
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
            executor = executor,
            errorMapping = ErrorMapping(strings),
            shellErrors = ShellErrors(strings),
            telemetry = Telemetry(store = MemoryQueue(), scope = scope),
            scope = scope,
            google = { null },
            createUnlockFlow = { graph, onSessionEnded ->
                UnlockFlow.create(
                    session = graph.session,
                    deviceLink = graph.deviceLink,
                    onSessionEnded = onSessionEnded,
                    secureStore = graph.secureStore,
                    keyConfirmation = AccountKeyConfirmationStore(confirmation),
                    scanner = (context.applicationContext as MemryApplication).graph.qrScanner,
                    executor = executor,
                    mapping = ErrorMapping(strings),
                    parentScope = scope,
                    clock = clock
                )
            }
        )
    }
}

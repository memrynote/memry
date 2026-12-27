package com.memrynote.app.device.auth

import android.content.Context
import android.os.UserManager
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.BuildConfig
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.features.auth.AuthComposition
import com.memrynote.app.features.auth.CLIENT_PLATFORM
import com.memrynote.app.features.auth.ShellErrors
import com.memrynote.app.features.auth.SignInAction
import com.memrynote.app.features.auth.SignInStore
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.GoogleSignInFlow
import com.memrynote.app.seams.GoogleSignInOutcome
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.AuthSession
import com.memrynote.core.AuthState
import com.memrynote.core.HttpRequest
import com.memrynote.core.HttpResponse
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.SocketHandle
import com.memrynote.core.SocketListener
import com.memrynote.core.SocketRequest
import com.memrynote.core.Transport
import com.memrynote.core.TransportException
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReconnectDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    private class FaultingTransport(
        private val inner: Transport,
        val failDeviceRegisterOffline: AtomicBoolean = AtomicBoolean(false)
    ) : Transport {
        override suspend fun send(request: HttpRequest): HttpResponse {
            if (request.url.endsWith("/auth/devices") && failDeviceRegisterOffline.get()) {
                throw TransportException.Offline()
            }
            return inner.send(request)
        }

        override fun openSocket(request: SocketRequest, listener: SocketListener): SocketHandle =
            inner.openSocket(request, listener)
    }

    @Test
    fun cancelAndTransientFailureDuringReconnectPreserveKeysAndRetrySucceeds() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val box = KeystoreSecretBox("test.reconnect.${UUID.randomUUID()}")
        val secureStore = makeStore(context, box)
        val server = MockWebServer().apply { start() }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val transport = FaultingTransport(OkHttpTransport(emitter = CoreEventEmitter { }))

        try {
            val executor = CoreExecutor(threadName = "device-test-reconnect")
            val session = buildSession(context, secureStore, server, transport, executor)
            val initialStore = makeSignInStore(context, session, executor, scope, AuthState.SignedOut)

            enqueueFullSignIn(server, "sub-owner", "jti-1")
            initialStore.email = "owner@example.com"
            initialStore.execute(SignInAction.SEND_CODE)
            initialStore.code = "123456"
            initialStore.execute(SignInAction.VERIFY)
            assertEquals(AuthState.Registered, initialStore.state.value)

            val masterKey = ByteArray(32) { (it + 11).toByte() }
            secureStore.set(SecureStoreKey.MASTER_KEY, masterKey)
            val signingKey = requireNotNull(secureStore.get(SecureStoreKey.DEVICE_SIGNING_KEY))

            expireSession(server, session, executor)
            assertKeysIntact(secureStore, masterKey, signingKey)

            val reconnect = makeSignInStore(context, session, executor, scope, AuthState.SessionExpired)
            verifyReconnectCancelAndRetry(reconnect, server, transport, secureStore, masterKey, signingKey)
            session.close()
        } finally {
            scope.cancel()
            server.close()
            box.destroy()
        }
    }

    private suspend fun expireSession(server: MockWebServer, session: AuthSession, executor: CoreExecutor) {
        server.enqueue(MockResponse(code = 401, body = """{"error":{"code":"AUTH_TOKEN_EXPIRED"}}"""))
        val expiredState =
            runCatching { executor.await { session.refresh() } }
                .getOrElse { executor.run { session.state() } }
        assertEquals(AuthState.SessionExpired, expiredState)
    }

    @Suppress("LongParameterList")
    private suspend fun verifyReconnectCancelAndRetry(
        reconnect: SignInStore,
        server: MockWebServer,
        transport: FaultingTransport,
        secureStore: KeystoreSecureStore,
        masterKey: ByteArray,
        signingKey: ByteArray
    ) {
        reconnect.email = "owner@example.com"
        server.enqueue(MockResponse(code = 200, body = """{"success":true,"expiresIn":600}"""))
        reconnect.execute(SignInAction.SEND_CODE)
        assertTrue(reconnect.isReconnecting)
        reconnect.execute(SignInAction.CANCEL_RECONNECT)
        assertEquals(AuthState.SessionExpired, reconnect.state.value)
        assertKeysIntact(secureStore, masterKey, signingKey)

        reconnect.execute(SignInAction.SIGN_IN_WITH_GOOGLE)
        assertEquals(AuthState.SessionExpired, reconnect.state.value)
        assertKeysIntact(secureStore, masterKey, signingKey)

        transport.failDeviceRegisterOffline.set(true)
        enqueueOtpAndVerify(server, "sub-owner", "jti-2")
        reconnect.execute(SignInAction.SEND_CODE)
        reconnect.code = "123456"
        reconnect.execute(SignInAction.VERIFY)
        transport.failDeviceRegisterOffline.set(false)
        assertEquals(AuthState.SetupPending, reconnect.state.value)
        reconnect.execute(SignInAction.CANCEL_RECONNECT)
        assertEquals(AuthState.SessionExpired, reconnect.state.value)
        assertNull(secureStore.get(SecureStoreKey.SETUP_TOKEN))
        assertKeysIntact(secureStore, masterKey, signingKey)

        enqueueFullSignIn(server, "sub-owner", "jti-3")
        reconnect.email = "owner2@example.com"
        reconnect.execute(SignInAction.SEND_CODE)
        reconnect.code = "123456"
        reconnect.execute(SignInAction.VERIFY)
        assertEquals(AuthState.Registered, reconnect.state.value)
        assertKeysIntact(secureStore, masterKey, signingKey)
    }

    private fun makeStore(context: Context, box: KeystoreSecretBox): KeystoreSecureStore {
        val userUnlocked: () -> Boolean = {
            context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: false
        }
        return KeystoreSecureStore(CoreEventEmitter { }, box, AtomicSecretFiles(scratch.root), userUnlocked)
    }

    private suspend fun buildSession(
        context: Context,
        secureStore: KeystoreSecureStore,
        server: MockWebServer,
        transport: Transport,
        executor: CoreExecutor
    ): AuthSession {
        val device = AuthComposition.device(BuildConfig.VERSION_NAME, ThisDevice(context))
        val baseUrl = server.url("").toString().trimEnd('/')
        return executor.run {
            AuthSession(
                transport = transport,
                secureStore = secureStore,
                baseUrl = baseUrl,
                clientPlatform = CLIENT_PLATFORM,
                device = device,
                signOutMarker = null
            )
        }
    }

    private fun makeSignInStore(
        context: Context,
        session: AuthSession,
        executor: CoreExecutor,
        scope: CoroutineScope,
        initial: AuthState
    ): SignInStore {
        val strings = AndroidErrorStrings(context)
        val device = ThisDevice(context)
        return SignInStore(
            session = session,
            executor = executor,
            mapping = ErrorMapping(strings, device),
            errors = ShellErrors(strings),
            initial = initial,
            google = GoogleSignInFlow { GoogleSignInOutcome.Cancelled },
            telemetry = Telemetry(store = MemoryQueue(), scope = scope),
            scope = scope,
            deviceNoun = device.noun
        )
    }

    private fun assertKeysIntact(store: KeystoreSecureStore, masterKey: ByteArray, signingKey: ByteArray) {
        assertArrayEquals(masterKey, store.get(SecureStoreKey.MASTER_KEY))
        assertArrayEquals(signingKey, store.get(SecureStoreKey.DEVICE_SIGNING_KEY))
    }

    private fun enqueueOtpAndVerify(server: MockWebServer, sub: String, jti: String) {
        val setup = fakeJwt("""{"sub":"$sub","jti":"$jti","exp":4102444800}""")
        server.enqueue(MockResponse(code = 200, body = """{"success":true,"expiresIn":600}"""))
        server.enqueue(MockResponse(code = 200, body = """{"success":true,"setupToken":"$setup"}"""))
    }

    private fun enqueueFullSignIn(server: MockWebServer, sub: String, jti: String) {
        enqueueOtpAndVerify(server, sub, jti)
        val access = fakeJwt("""{"sub":"$sub","device_id":"dev-1","exp":4102444800}""")
        server.enqueue(
            MockResponse(
                code = 200,
                body = """{"success":true,"deviceId":"dev-1","accessToken":"$access","refreshToken":"ref-$jti"}"""
            )
        )
    }

    private fun fakeJwt(payloadJson: String): String {
        val flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
        val header = Base64.encodeToString("""{"alg":"EdDSA","typ":"JWT"}""".toByteArray(), flags)
        val payload = Base64.encodeToString(payloadJson.toByteArray(), flags)
        return "$header.$payload.sig"
    }
}

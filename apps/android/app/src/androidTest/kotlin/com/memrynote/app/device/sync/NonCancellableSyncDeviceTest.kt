package com.memrynote.app.device.sync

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
import com.memrynote.app.features.sync.AttachmentRefusals
import com.memrynote.app.features.sync.CoreVaultFilling
import com.memrynote.app.features.sync.SyncTelemetry
import com.memrynote.app.features.sync.VaultSignals
import com.memrynote.app.seams.OkHttpTransport
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.AuthSession
import com.memrynote.core.SecureStoreKey
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NonCancellableSyncDeviceTest {
    @get:Rule
    val scratch = ScratchVault()

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun coreVaultFillingFinishesMultiPagePassAfterCallerCoroutineCancels() = runBlocking {
        val firstHit = CountDownLatch(1)
        val releaseFirst = CountDownLatch(1)
        val secondHit = CountDownLatch(1)
        val recordedPaths = CopyOnWriteArrayList<String>()

        val server =
            MockWebServer().apply {
                dispatcher = pagedChangesDispatcher(firstHit, releaseFirst, secondHit, recordedPaths)
                start()
            }
        val executor = CoreExecutor(threadName = "device-test-sync-noncancel")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val session = buildRegisteredSession(server, executor)
        val sync = executor.run { scratch.vault.sync(session) }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val mapping = ErrorMapping(AndroidErrorStrings(context), ThisDevice(context))
        val telemetry =
            SyncTelemetry(
                telemetry = Telemetry(store = MemoryQueue(), scope = scope),
                mapping = mapping,
                scope = scope
            )
        val filling =
            CoreVaultFilling(
                sync = sync,
                executor = executor,
                signals = VaultSignals(),
                telemetry = telemetry,
                refusals = AttachmentRefusals(),
                vaultId = ScratchVault.VAULT_ID,
                vaultName = "Sync Test"
            )

        try {
            val callerJob = launch(Dispatchers.Default) { filling.syncNow() }
            assertTrue("first /sync/changes request must arrive", firstHit.await(WAIT_SECONDS, TimeUnit.SECONDS))

            callerJob.cancelAndJoin()
            releaseFirst.countDown()

            assertTrue(
                "second /sync/changes page must still arrive after caller cancelled; saw=$recordedPaths",
                secondHit.await(WAIT_SECONDS, TimeUnit.SECONDS)
            )
            val changesPaths = recordedPaths.filter { it.startsWith("/sync/changes") }
            assertTrue("expected >= 2 ordered changes pages, saw $changesPaths", changesPaths.size >= 2)
            assertFalse("first page must not carry cursor=1", changesPaths[0].contains("cursor=1"))
            assertTrue("second page must request cursor=1", changesPaths[1].contains("cursor=1"))
        } finally {
            releaseFirst.countDown()
            filling.close()
            session.close()
            scope.cancel()
            server.close()
        }
    }

    @Test
    fun directUniFfiSyncNowDropsRemainingPagesWhenCallerCancels() = runBlocking {
        val firstHit = CountDownLatch(1)
        val releaseFirst = CountDownLatch(1)
        val secondHit = CountDownLatch(1)
        val recordedPaths = CopyOnWriteArrayList<String>()

        val server =
            MockWebServer().apply {
                dispatcher = pagedChangesDispatcher(firstHit, releaseFirst, secondHit, recordedPaths)
                start()
            }
        val executor = CoreExecutor(threadName = "device-test-sync-direct")
        val session = buildRegisteredSession(server, executor)
        val sync = executor.run { scratch.vault.sync(session) }

        try {
            val callerJob = launch(Dispatchers.Default) { sync.syncNow() }
            assertTrue("first /sync/changes request must arrive", firstHit.await(WAIT_SECONDS, TimeUnit.SECONDS))

            callerJob.cancelAndJoin()
            releaseFirst.countDown()

            assertFalse(
                "direct UniFFI suspend call should drop on cancellation; saw=$recordedPaths",
                secondHit.await(NO_FOLLOW_UP_MS, TimeUnit.MILLISECONDS)
            )
        } finally {
            releaseFirst.countDown()
            sync.close()
            session.close()
            server.close()
        }
    }

    private suspend fun buildRegisteredSession(server: MockWebServer, executor: CoreExecutor): AuthSession {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = scratch.secureStore
        val accessJwt = fakeJwt("""{"sub":"user-sync","device_id":"dev-sync-1","exp":4102444800}""")
        store.set(SecureStoreKey.MASTER_KEY, ByteArray(MASTER_KEY_BYTES) { (it + 7).toByte() })
        store.set(SecureStoreKey.ACCESS_TOKEN, accessJwt.toByteArray())
        store.set(SecureStoreKey.REFRESH_TOKEN, "refresh-fixture-value".toByteArray())

        val transport = OkHttpTransport(emitter = CoreEventEmitter { })
        val device = AuthComposition.device(BuildConfig.VERSION_NAME, ThisDevice(context))
        val baseUrl = server.url("").toString().trimEnd('/')
        return executor.run {
            AuthSession(
                transport = transport,
                secureStore = store,
                baseUrl = baseUrl,
                clientPlatform = CLIENT_PLATFORM,
                device = device,
                signOutMarker = null
            )
        }
    }

    private fun pagedChangesDispatcher(
        firstHit: CountDownLatch,
        releaseFirst: CountDownLatch,
        secondHit: CountDownLatch,
        recordedPaths: MutableList<String>
    ): Dispatcher = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.target
            recordedPaths.add(path)
            return when {
                path.startsWith("/sync/changes") && path.contains("cursor=1") -> {
                    secondHit.countDown()
                    MockResponse(
                        code = 200,
                        body = """{"items":[],"deleted":[],"hasMore":false,"nextCursor":1,"serverTime":1700000000}"""
                    )
                }

                path.startsWith("/sync/changes") -> {
                    firstHit.countDown()
                    releaseFirst.await(WAIT_SECONDS, TimeUnit.SECONDS)
                    MockResponse(
                        code = 200,
                        body = """{"items":[],"deleted":[],"hasMore":true,"nextCursor":1,"serverTime":1700000000}"""
                    )
                }

                path.startsWith("/auth/devices") ->
                    MockResponse(code = 200, body = """{"devices":[]}""")

                else -> MockResponse(code = 200, body = "{}")
            }
        }
    }

    private fun fakeJwt(payloadJson: String): String {
        val flags = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
        val header = Base64.encodeToString("""{"alg":"EdDSA","typ":"JWT"}""".toByteArray(), flags)
        val payload = Base64.encodeToString(payloadJson.toByteArray(), flags)
        return "$header.$payload.sig"
    }

    companion object {
        private const val MASTER_KEY_BYTES = 32
        private const val WAIT_SECONDS = 5L
        private const val NO_FOLLOW_UP_MS = 500L
    }
}

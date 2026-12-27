package com.memrynote.app.device

import android.os.Build
import android.os.UserManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.BuildConfig
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.seams.AtomicSecretFiles
import com.memrynote.app.seams.ClientIdentity
import com.memrynote.app.seams.KeystoreSecretBox
import com.memrynote.app.seams.KeystoreSecureStore
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.AuthSession
import com.memrynote.core.DeviceDescriptor
import com.memrynote.core.HttpRequest
import com.memrynote.core.HttpResponse
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.SocketHandle
import com.memrynote.core.SocketListener
import com.memrynote.core.SocketRequest
import com.memrynote.core.Transport
import com.memrynote.core.TransportException
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ClientHeaderDeviceTest {
    @get:Rule
    val scratch = ScratchDir()

    @Test
    fun authSessionSendTelemetryCarriesAndroidClientHeader() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val alias = "test.client-header.${UUID.randomUUID()}"
        val box = KeystoreSecretBox(alias)
        val files = AtomicSecretFiles(scratch.root)
        val userUnlocked: () -> Boolean = {
            context.getSystemService(UserManager::class.java)?.isUserUnlocked ?: false
        }
        val secureStore = KeystoreSecureStore(CoreEventEmitter { }, box, files, userUnlocked)
        val recorded = CopyOnWriteArrayList<HttpRequest>()
        val recordingTransport =
            object : Transport {
                override suspend fun send(request: HttpRequest): HttpResponse {
                    recorded.add(request)
                    return HttpResponse(status = 202.toUShort(), headers = emptyMap(), body = ByteArray(0))
                }

                override fun openSocket(request: SocketRequest, listener: SocketListener): SocketHandle =
                    throw TransportException.Failed("unused")
            }

        try {
            secureStore.set(SecureStoreKey.ACCESS_TOKEN, "test-access-token".toByteArray())
            val executor = CoreExecutor(threadName = "device-test-client-header")
            val version = ClientIdentity.appVersion()
            val descriptor =
                DeviceDescriptor(
                    name = "Android Test Device",
                    platform = ClientIdentity.devicePlatform,
                    formFactor = null,
                    osVersion = "Android ${Build.VERSION.RELEASE}",
                    appVersion = version,
                    vaultId = null
                )
            val session =
                executor.run {
                    AuthSession(
                        transport = recordingTransport,
                        secureStore = secureStore,
                        baseUrl = "https://sync-staging.memrynote.com",
                        clientPlatform = ClientIdentity.CLIENT_PLATFORM,
                        device = descriptor,
                        signOutMarker = null
                    )
                }
            session.use {
                executor.await { it.sendTelemetry("{\"events\":[]}".toByteArray()) }
            }

            assertTrue("expected at least one recorded request", recorded.isNotEmpty())
            val request = recorded[0]
            assertEquals("android/${BuildConfig.VERSION_NAME}", request.headers["x-memry-client"])
        } finally {
            box.destroy()
        }
    }
}

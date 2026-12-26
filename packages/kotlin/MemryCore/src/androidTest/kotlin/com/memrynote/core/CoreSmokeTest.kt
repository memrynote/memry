package com.memrynote.core

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CoreSmokeTest {
    @Test
    fun coreVersionMatchesCrate() {
        assertEquals("0.1.0", coreVersion())
    }

    @Test
    fun recoveryPhraseRoundTripsAndRejectsShortPhrase() {
        val phrase = generateRecoveryPhrase()
        val words = phrase.trim().split(Regex("\\s+"))
        assertEquals(24, words.size)
        assertEquals(phrase, validateRecoveryPhrase(phrase))

        val twelveWords = words.take(12).joinToString(" ")
        try {
            validateRecoveryPhrase(twelveWords)
            fail("expected RecoveryException.WrongWordCount for 12-word phrase")
        } catch (error: RecoveryException.WrongWordCount) {
            assertEquals(12UL, error.actual)
        }
    }

    @Test
    fun compressionAndRecordEnvelopeVectorsMatchStockZlib() {
        val compression = readVectorJson("compression.json")
        val cases = compression.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val item = cases.getJSONObject(i)
            val name = item.getString("name")
            val input = hexToBytes(item.getString("inputHex"))
            assertEquals(name, item.getInt("inputBytes"), input.size)

            val framed = compressPayload(input)
            assertEquals(name, item.getString("expectedFrameHex"), framed.toHexString())

            if (!item.isNull("expectedFlag")) {
                val expectedFlag = item.getInt("expectedFlag")
                assertEquals(name, expectedFlag, framed[0].toInt() and 0xff)
                if (expectedFlag == 1) {
                    assertEquals(name, 0x78, framed[1].toInt() and 0xff)
                    assertEquals(name, 0x9c, framed[2].toInt() and 0xff)
                }
            }

            assertEquals(name, item.getString("expectedInflatedHex"), decompressPayload(framed).toHexString())
        }

        val readerCases = compression.getJSONArray("readerCases")
        for (i in 0 until readerCases.length()) {
            val item = readerCases.getJSONObject(i)
            val name = item.getString("name")
            val inflated = decompressPayload(hexToBytes(item.getString("frameHex")))
            assertEquals(name, item.getString("expectedInflatedHex"), inflated.toHexString())
        }

        val errorCases = compression.getJSONArray("errorCases")
        for (i in 0 until errorCases.length()) {
            val item = errorCases.getJSONObject(i)
            val name = item.getString("name")
            val frame = hexToBytes(item.getString("frameHex"))
            if (name.contains("truncated")) {
                try {
                    decompressPayload(frame)
                    fail("expected IncompleteDeflateStream for $name")
                } catch (_: CompressException.IncompleteDeflateStream) {
                    // Expected: truncated deflate stream must fail closed.
                }
            } else {
                try {
                    decompressPayload(frame)
                    fail("expected CompressException for $name")
                } catch (_: CompressException) {
                    // Expected.
                }
            }
        }

        val expectedCompressionCount = compression.getJSONObject("meta").getInt("caseCount")
        assertEquals(
            expectedCompressionCount,
            cases.length() + readerCases.length() + errorCases.length(),
        )

        val envelope = readVectorJson("record-envelope.json")
        val envelopeCases = envelope.getJSONArray("cases")
        for (i in 0 until envelopeCases.length()) {
            val item = envelopeCases.getJSONObject(i)
            val name = item.getString("name")
            val content = item.getJSONObject("input").getString("contentUtf8").toByteArray(Charsets.UTF_8)
            val framed = compressPayload(content)
            assertEquals(name, item.getJSONObject("expected").getString("compressedHex"), framed.toHexString())
            assertArrayEquals(name, content, decompressPayload(framed))
        }
        assertTrue("record-envelope.json cases must be non-empty", envelopeCases.length() > 0)
    }

    @Test
    fun vaultTasksCreateAndReadProjectUsingForeignSecureStore() {
        val targetContext = InstrumentationRegistry.getInstrumentation().targetContext
        val vaultDir = File(targetContext.cacheDir, "memry-core-smoke-${UUID.randomUUID()}")
        assertTrue("failed to create scratch vault dir", vaultDir.mkdirs())
        try {
            val store = InMemorySecureStore()
            Vault.open("smoke-vault", vaultDir.absolutePath).use { vault ->
                vault.tasks(store).use { tasks ->
                    val projectId = tasks.createProject(
                        ProjectDraft(
                            name = "Smoke Project",
                            description = "Created from Android CoreSmokeTest",
                            color = null,
                            icon = null,
                            statuses = null,
                        ),
                    )
                    val created = tasks.projects(includeArchived = false).firstOrNull { it.id == projectId }
                    assertNotNull("created project should be readable", created)
                    assertEquals("Smoke Project", created!!.name)
                }
            }
        } finally {
            vaultDir.deleteRecursively()
        }
    }

    @Test
    fun runtimeHostAndAsyncTelemetrySendCompleteOverCoroutineBridge() = runBlocking {
        RuntimeHost().use { host ->
            assertEquals(AppPhase.FOREGROUND, host.phase())
            val transport = StubTransport()
            val store = InMemorySecureStore()
            val device = DeviceDescriptor(
                name = "Android Smoke Test",
                platform = DevicePlatform.ANDROID,
                formFactor = null,
                osVersion = "31",
                appVersion = "0.1.0",
                vaultId = null,
            )
            AuthSession(
                transport = transport,
                secureStore = store,
                baseUrl = "https://sync.memrynote.test",
                clientPlatform = "android",
                device = device,
                signOutMarker = null,
            ).use { session ->
                val delivery = withTimeout(10_000L) {
                    session.sendTelemetry("{\"events\":[]}".toByteArray(Charsets.UTF_8))
                }
                assertEquals(TelemetryDelivery.ACCEPTED, delivery)
            }
        }
    }

    private fun readVectorJson(assetName: String): JSONObject {
        val assets = InstrumentationRegistry.getInstrumentation().context.assets
        val text = assets.open(assetName).bufferedReader(Charsets.UTF_8).use { it.readText() }
        return JSONObject(text)
    }

    private fun hexToBytes(hex: String): ByteArray {
        require(hex.length % 2 == 0) { "odd hex length: ${hex.length}" }
        return ByteArray(hex.length / 2) { index ->
            hex.substring(index * 2, index * 2 + 2).toInt(16).toByte()
        }
    }

    private fun ByteArray.toHexString(): String = joinToString("") { "%02x".format(it.toInt() and 0xff) }
}

private class InMemorySecureStore : SecureStore {
    private val entries = ConcurrentHashMap<SecureStoreKey, ByteArray>().apply {
        put(SecureStoreKey.DEVICE_SIGNING_KEY, ByteArray(64) { it.toByte() })
    }

    override fun get(key: SecureStoreKey): ByteArray? = entries[key]?.copyOf()

    override fun set(key: SecureStoreKey, value: ByteArray) {
        entries[key] = value.copyOf()
    }

    override fun delete(key: SecureStoreKey) {
        entries.remove(key)
    }

    override fun clear() {
        entries.clear()
    }
}

private class StubTransport : Transport {
    override suspend fun send(request: HttpRequest): HttpResponse = HttpResponse(
        status = 200u,
        headers = emptyMap(),
        body = "{}".toByteArray(Charsets.UTF_8),
    )

    override fun openSocket(request: SocketRequest, listener: SocketListener): SocketHandle {
        throw TransportException.Failed("socket unused in smoke test")
    }
}

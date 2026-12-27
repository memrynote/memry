package com.memrynote.app.seams

import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.core.HttpRequest
import com.memrynote.core.TransportException
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.UnknownHostException
import java.net.UnknownServiceException
import java.security.KeyStore
import java.security.cert.CertificateException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.SocketEffect
import okhttp3.CookieJar
import okhttp3.Headers.Companion.headersOf
import okhttp3.internal.http2.ConnectionShutdownException
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OkHttpTransportTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun tearDown() {
        server.close()
    }

    @Test
    fun returns429WithLowercasedJoinedHeadersRedactedLogsAndHold() = runBlocking {
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val holdBegins = AtomicInteger(0)
        val holdReleases = AtomicInteger(0)
        val hold =
            ExchangeHold {
                holdBegins.incrementAndGet()
                val release = { holdReleases.incrementAndGet().let { Unit } }
                release
            }
        val transport =
            OkHttpTransport(
                emitter = CoreEventEmitter { },
                exchangeHold = hold,
                log = Log.capturing { level, line -> logs.add(level to line) }
            )
        val headers = headersOf("Retry-After", "12", "Set-Cookie", "a=1", "Set-Cookie", "b=2", "X-Custom", "val")
        server.enqueue(MockResponse.Builder().code(429).headers(headers).body("rate limited").build())

        val response =
            transport.send(
                HttpRequest(
                    method = "POST",
                    url = server.url("/sync/push").toString(),
                    headers = mapOf("X-Memry-Client" to "android/0.1.0", "Authorization" to "Bearer secret-token"),
                    body = "{\"ok\":true}".toByteArray(),
                    timeoutMs = 5_000UL
                )
            )
        assertEquals(429.toUShort(), response.status)
        assertEquals("12", response.headers["retry-after"])
        assertEquals("a=1, b=2", response.headers["set-cookie"])
        assertEquals("val", response.headers["x-custom"])
        assertTrue(response.headers.keys.all { it == it.lowercase() })
        assertArrayEquals("rate limited".toByteArray(), response.body)

        val recorded = server.takeRequest()
        assertEquals("android/0.1.0", recorded.headers["x-memry-client"])
        assertEquals("Bearer secret-token", recorded.headers["authorization"])
        assertEquals(1, holdBegins.get())
        assertEquals(1, holdReleases.get())

        assertTrue(logs.any { it == (LogLevel.INFO to "http exchange completed [status=429]") })
        assertTrue(logs.any { it.first == LogLevel.DEBUG && it.second.startsWith("http exchange elapsed [ms=") })
        assertTrue(logs.none { (_, l) -> l.contains("sync/push") || l.contains("secret-token") || l.contains("rate") })
    }

    @Test
    fun returns302UnfollowedWithoutCookiesAnd500WithEmptyBody() = runBlocking {
        val transport = OkHttpTransport(emitter = CoreEventEmitter { }, log = Log.capturing { _, _ -> })

        server.enqueue(
            MockResponse.Builder()
                .code(302)
                .addHeader("Location", server.url("/redirect-target").toString())
                .addHeader("Set-Cookie", "session=leak")
                .body("")
                .build()
        )
        val r302 =
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = server.url("/check").toString(),
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 5_000UL
                )
            )
        assertEquals(302.toUShort(), r302.status)
        assertEquals(server.url("/redirect-target").toString(), r302.headers["location"])
        assertEquals(0, r302.body.size)
        server.takeRequest()

        server.enqueue(MockResponse.Builder().code(500).body("").build())
        val r500 =
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = server.url("/err").toString(),
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 5_000UL
                )
            )
        assertEquals(500.toUShort(), r500.status)
        assertEquals(0, r500.body.size)
        assertNull(server.takeRequest().headers["Cookie"])
    }

    @Test
    fun dribblingServerTripsWholeCallDeadlineAsTimeout() = runBlocking {
        val transport = OkHttpTransport(emitter = CoreEventEmitter { })
        server.enqueue(
            MockResponse.Builder()
                .code(200)
                .throttleBody(bytesPerPeriod = 1L, period = 1L, unit = TimeUnit.SECONDS)
                .body("0123456789")
                .build()
        )

        try {
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = server.url("/dribble").toString(),
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 300UL
                )
            )
            fail("expected Timeout")
        } catch (e: TransportException.Timeout) {
            assertTrue("expected elapsedMs >= 200, got ${e.elapsedMs}", e.elapsedMs >= 200UL)
        }
    }

    @Test
    fun coroutineCancelledMidFlightThrowsCancelledAndReleasesHold() = runBlocking {
        val holdReleases = AtomicInteger(0)
        val transport =
            OkHttpTransport(
                emitter = CoreEventEmitter { },
                exchangeHold = ExchangeHold { { holdReleases.incrementAndGet() } }
            )
        server.enqueue(
            MockResponse.Builder()
                .code(200)
                .headersDelay(10L, TimeUnit.SECONDS)
                .body("late")
                .build()
        )

        var caught: TransportException? = null
        val job =
            async {
                try {
                    transport.send(
                        HttpRequest(
                            method = "GET",
                            url = server.url("/stall").toString(),
                            headers = emptyMap(),
                            body = null,
                            timeoutMs = 30_000UL
                        )
                    )
                } catch (e: TransportException) {
                    caught = e
                }
            }
        delay(100L)
        job.cancel()
        job.join()
        assertTrue("expected Cancelled, got $caught", caught is TransportException.Cancelled)
        assertEquals(1, holdReleases.get())
    }

    @Test
    fun selfSignedCertificateFailsWithTls() = runBlocking {
        val tlsServer = MockWebServer()
        tlsServer.useHttps(selfSignedSslContext().socketFactory)
        tlsServer.start(InetAddress.getByName("127.0.0.1"), 0)
        try {
            tlsServer.enqueue(MockResponse.Builder().code(200).body("secret").build())
            val transport = OkHttpTransport(emitter = CoreEventEmitter { }, log = Log.capturing { _, _ -> })
            try {
                transport.send(
                    HttpRequest(
                        method = "GET",
                        url = "https://127.0.0.1:${tlsServer.port}/tls-test",
                        headers = emptyMap(),
                        body = null,
                        timeoutMs = 5_000UL
                    )
                )
                fail("expected Tls")
            } catch (e: TransportException.Tls) {
                assertTrue(e.what.startsWith("TLS failure "))
                assertFalse(e.what.contains("127.0.0.1"))
            }
        } finally {
            tlsServer.close()
        }
    }

    @Test
    fun closedPortFailsWithOffline() = runBlocking {
        val closedPort = ServerSocket(0).use { it.localPort }
        val transport = OkHttpTransport(emitter = CoreEventEmitter { })
        try {
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = "http://127.0.0.1:$closedPort/offline",
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 5_000UL
                )
            )
            fail("expected Offline")
        } catch (_: TransportException.Offline) {
            // expected
        }
    }

    @Test
    fun truncatedBodyAndUnparseableUrlFailWithFailed() = runBlocking {
        val transport = OkHttpTransport(emitter = CoreEventEmitter { })

        try {
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = "not a valid url",
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 5_000UL
                )
            )
            fail("expected Failed for unparseable URL")
        } catch (e: TransportException.Failed) {
            assertEquals("the request URL could not be parsed", e.what)
        }

        // Body shorter than Content-Length.
        server.enqueue(
            MockResponse.Builder()
                .code(200)
                .setHeader("Content-Length", "100")
                .body(Buffer().writeUtf8("short"))
                .onResponseBody(SocketEffect.CloseSocket())
                .build()
        )
        try {
            transport.send(
                HttpRequest(
                    method = "GET",
                    url = server.url("/truncated").toString(),
                    headers = emptyMap(),
                    body = null,
                    timeoutMs = 5_000UL
                )
            )
            fail("expected Failed for truncated body")
        } catch (e: TransportException.Failed) {
            assertEquals("the response body could not be buffered", e.what)
        }
    }

    @Test
    fun defaultClientDisablesRedirectsRetriesCacheCookiesAndTimeouts() {
        val client = OkHttpTransport.defaultClient()
        assertFalse(client.followRedirects)
        assertFalse(client.followSslRedirects)
        assertFalse(client.retryOnConnectionFailure)
        assertNull(client.cache)
        assertEquals(CookieJar.NO_COOKIES, client.cookieJar)
        assertEquals(0, client.connectTimeoutMillis)
        assertEquals(0, client.readTimeoutMillis)
        assertEquals(0, client.writeTimeoutMillis)
        assertEquals(0, client.callTimeoutMillis)
        assertEquals(0, client.pingIntervalMillis)
    }

    @Test
    fun errorMappingCoversOfflineTlsAndNeverCopiesExceptionMessages() {
        assertTrue(
            TransportErrors.map(UnknownHostException("sync.example.com"), 10UL, false) is TransportException.Offline
        )
        assertTrue(TransportErrors.map(ConnectionShutdownException(), 10UL, false) is TransportException.Offline)

        val cleartextRefused = TransportErrors.map(UnknownServiceException("CLEARTEXT to host"), 10UL, false)
        assertTrue(cleartextRefused is TransportException.Tls)
        assertEquals("TLS failure UnknownServiceException", (cleartextRefused as TransportException.Tls).what)

        val wrappedCert = TransportErrors.map(IOException("https://secret", CertificateException("bad")), 10UL, false)
        assertTrue(wrappedCert is TransportException.Tls)
        assertFalse((wrappedCert as TransportException.Tls).what.contains("https://secret"))

        val generic = TransportErrors.map(IllegalStateException("https://secret-host/path"), 10UL, false)
        assertTrue(generic is TransportException.Failed)
        assertEquals("IllegalStateException", (generic as TransportException.Failed).what)
    }

    private fun selfSignedSslContext(): SSLContext {
        val keystoreFile = File(tempFolder.root, "ephemeral-localhost.p12")
        val keytool = File(System.getProperty("java.home"), "bin/keytool").path
        val process =
            ProcessBuilder(
                keytool,
                "-genkeypair",
                "-alias",
                "localhost",
                "-keyalg",
                "RSA",
                "-keysize",
                "2048",
                "-validity",
                "1",
                "-dname",
                "CN=localhost",
                "-ext",
                "SAN=DNS:localhost,IP:127.0.0.1",
                "-storetype",
                "PKCS12",
                "-keystore",
                keystoreFile.path,
                "-storepass",
                "ephemeral",
                "-keypass",
                "ephemeral",
                "-noprompt"
            )
                .redirectErrorStream(true)
                .start()
        val exitCode = process.waitFor()
        assertEquals("keytool failed: ${process.inputStream.bufferedReader().readText()}", 0, exitCode)

        val keyStore = KeyStore.getInstance("PKCS12")
        keystoreFile.inputStream().use { keyStore.load(it, "ephemeral".toCharArray()) }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        kmf.init(keyStore, "ephemeral".toCharArray())
        return SSLContext.getInstance("TLS").apply {
            init(kmf.keyManagers, null, null)
        }
    }
}

package com.memrynote.app.seams

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.core.AppPhase
import com.memrynote.core.SocketListener
import com.memrynote.core.SocketRequest
import com.memrynote.core.TransportException
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class SocketConnectionTest {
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

    private class RecordingListener : SocketListener {
        val opened = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val errored = CountDownLatch(1)
        val messages = CopyOnWriteArrayList<ByteArray>()
        val closedEvents = CopyOnWriteArrayList<Pair<UShort, String>>()
        val errors = CopyOnWriteArrayList<TransportException>()
        var messageLatch = CountDownLatch(1)

        override fun onOpen() {
            opened.countDown()
        }

        override fun onMessage(payload: ByteArray) {
            messages.add(payload)
            messageLatch.countDown()
        }

        override fun onClosed(code: UShort, reason: String) {
            closedEvents.add(code to reason)
            closed.countDown()
        }

        override fun onError(error: TransportException) {
            errors.add(error)
            errored.countDown()
        }
    }

    @Test
    fun sendsUtf8AsTextFramesBinaryAsBinaryFramesAndDeliversUnread() {
        val serverTextFrames = CopyOnWriteArrayList<String>()
        val serverBinaryFrames = CopyOnWriteArrayList<ByteArray>()
        val serverGotBoth = CountDownLatch(2)
        val serverClosed = CountDownLatch(1)

        server.enqueue(
            MockResponse.Builder()
                .webSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            webSocket.send("{\"hint\":1}")
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            serverTextFrames.add(text)
                            serverGotBoth.countDown()
                        }

                        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                            serverBinaryFrames.add(bytes.toByteArray())
                            serverGotBoth.countDown()
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(code, null)
                        }

                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                            serverClosed.countDown()
                        }
                    }
                )
                .build()
        )

        val events = CopyOnWriteArrayList<CoreEvent>()
        val eventsRecorded = CountDownLatch(3)
        val emitter = CoreEventEmitter {
            events.add(it)
            eventsRecorded.countDown()
        }
        val transport = OkHttpTransport(emitter, log = Log.capturing { _, _ -> })
        val listener = RecordingListener()
        val handle =
            transport.openSocket(
                SocketRequest(
                    url = server.url("/sync/ws").toString(),
                    headers = mapOf("Authorization" to "Bearer tok")
                ),
                listener
            )

        assertTrue(listener.opened.await(5, TimeUnit.SECONDS))
        assertTrue(listener.messageLatch.await(5, TimeUnit.SECONDS))
        assertArrayEquals("{\"hint\":1}".toByteArray(), listener.messages[0])

        val nonUtf8 = byteArrayOf(0xFF.toByte(), 0xFE.toByte(), 0x00)
        handle.send("ping".toByteArray())
        handle.send(nonUtf8)

        assertTrue(serverGotBoth.await(5, TimeUnit.SECONDS))
        assertEquals(listOf("ping"), serverTextFrames)
        assertEquals(1, serverBinaryFrames.size)
        assertArrayEquals(nonUtf8, serverBinaryFrames[0])

        // Close reports asynchronously with 1000 and subsequent send throws SocketClosed.
        handle.closeSocket()
        assertTrue(listener.closed.await(5, TimeUnit.SECONDS))
        assertTrue(serverClosed.await(5, TimeUnit.SECONDS))
        assertEquals(1, listener.closedEvents.size)
        assertEquals(1000.toUShort(), listener.closedEvents[0].first)
        assertTrue(listener.errors.isEmpty())

        try {
            handle.send("ping".toByteArray())
            fail("expected SocketClosed")
        } catch (e: TransportException.SocketClosed) {
            assertEquals(1000.toUShort(), e.code)
        }

        assertTrue("expected open, message and close events", eventsRecorded.await(5, TimeUnit.SECONDS))
        assertTrue(events.all { it == CoreEvent(CoreEventTopic.REALTIME_SOCKET) })
        assertTrue(events.size >= 3)
    }

    @Test
    fun refusedHandshakesReportHandshakeRejectedFor401403426() {
        val transport = OkHttpTransport(CoreEventEmitter { }, log = Log.capturing { _, _ -> })

        for (status in listOf(401, 403, 426)) {
            server.enqueue(MockResponse.Builder().code(status).body("nope").build())
            val listener = RecordingListener()
            transport.openSocket(
                SocketRequest(url = server.url("/sync/ws").toString(), headers = emptyMap()),
                listener
            )
            assertTrue("expected error for status $status", listener.errored.await(5, TimeUnit.SECONDS))
            assertEquals(1, listener.errors.size)
            val err = listener.errors[0]
            assertTrue("expected HandshakeRejected, got $err", err is TransportException.HandshakeRejected)
            assertEquals(status.toUShort(), (err as TransportException.HandshakeRejected).status)
            assertTrue(listener.closedEvents.isEmpty())
        }
    }

    @Test
    fun serverClose4001ReportsExactCodeOnce() {
        server.enqueue(
            MockResponse.Builder()
                .webSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            webSocket.close(4001, "replaced")
                        }
                    }
                )
                .build()
        )
        val transport = OkHttpTransport(CoreEventEmitter { }, log = Log.capturing { _, _ -> })
        val listener = RecordingListener()
        transport.openSocket(
            SocketRequest(url = server.url("/sync/ws").toString(), headers = emptyMap()),
            listener
        )

        assertTrue(listener.closed.await(5, TimeUnit.SECONDS))
        assertEquals(listOf(4001.toUShort() to "replaced"), listener.closedEvents)
        assertTrue(listener.errors.isEmpty())
    }

    @Test
    fun backgroundPhaseClosesLiveSocketsWith1001AndForegroundDoesNothing() {
        val serverSawClose = CountDownLatch(1)
        server.enqueue(
            MockResponse.Builder()
                .webSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(code, null)
                            serverSawClose.countDown()
                        }
                    }
                )
                .build()
        )
        val logs = CopyOnWriteArrayList<Pair<LogLevel, String>>()
        val transport =
            OkHttpTransport(
                emitter = CoreEventEmitter { },
                log = Log.capturing { level, line -> logs.add(level to line) }
            )
        val listener = RecordingListener()
        val handle =
            transport.openSocket(
                SocketRequest(url = server.url("/sync/ws").toString(), headers = emptyMap()),
                listener
            )
        assertTrue(listener.opened.await(5, TimeUnit.SECONDS))

        // Foreground does nothing.
        transport.phaseChanged(AppPhase.FOREGROUND)
        assertTrue(listener.closedEvents.isEmpty())

        // Background closes live socket with 1001 immediately and logs count.
        transport.phaseChanged(AppPhase.BACKGROUND)
        assertEquals(listOf(1001.toUShort() to "the app left the foreground"), listener.closedEvents)
        assertTrue(logs.any { it == (LogLevel.NOTICE to "realtime sockets closed for background [count=1]") })
        assertTrue(serverSawClose.await(5, TimeUnit.SECONDS))

        // Keep handle referenced until after background close so reaper does not race this test.
        try {
            handle.send("ping".toByteArray())
            fail("expected SocketClosed")
        } catch (e: TransportException.SocketClosed) {
            assertEquals(1001.toUShort(), e.code)
        }
    }

    @Test
    @Suppress("ExplicitGarbageCollectionCall")
    fun droppedHandleReapsAndEndsSocketSilently() {
        val serverEnded = CountDownLatch(1)
        server.enqueue(
            MockResponse.Builder()
                .webSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                            serverEnded.countDown()
                        }

                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                            serverEnded.countDown()
                        }
                    }
                )
                .build()
        )

        val transport = OkHttpTransport(CoreEventEmitter { }, log = Log.capturing { _, _ -> })
        val listener = RecordingListener()
        openAndDropHandle(transport, listener)

        var ended = false
        for (attempt in 0 until 40) {
            System.gc()
            if (serverEnded.await(100, TimeUnit.MILLISECONDS)) {
                ended = true
                break
            }
        }
        assertTrue("server did not see socket end after handle became unreachable", ended)
        assertTrue(listener.closedEvents.isEmpty())
        assertTrue(listener.errors.isEmpty())
    }

    private fun openAndDropHandle(transport: OkHttpTransport, listener: RecordingListener) {
        val handle =
            transport.openSocket(
                SocketRequest(url = server.url("/sync/ws").toString(), headers = emptyMap()),
                listener
            )
        assertTrue(listener.opened.await(5, TimeUnit.SECONDS))
        handle.send("ping".toByteArray())
    }
}

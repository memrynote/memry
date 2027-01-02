package com.memrynote.app.device.auth

import com.memrynote.core.HttpRequest
import com.memrynote.core.SocketListener
import com.memrynote.core.SocketRequest
import com.memrynote.core.TransportException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivateTransportDeviceTest {
    @Test
    fun exactOriginIncludesPortForHttpsAndWebSocketUpgrade() {
        PrivateOrigins().use { origins ->
            val a = origins.origin(origins.first)
            val b = origins.origin(origins.second)
            val transport = origins.transport(a)
            val opened = CountDownLatch(1)
            val listener = object : SocketListener {
                override fun onOpen() = opened.countDown()
                override fun onMessage(payload: ByteArray) = Unit
                override fun onClosed(code: UShort, reason: String) = Unit
                override fun onError(error: TransportException) = Unit
            }
            fun send(origin: String) = runBlocking {
                transport.send(HttpRequest("GET", "$origin/pack", emptyMap(), null, 5000UL))
            }
            fun socket(origin: String) = transport.openSocket(SocketRequest("$origin/sync/ws", emptyMap()), listener)
            origins.first.enqueue(MockResponse.Builder().code(302).addHeader("Location", "$b/pack").build())
            assertEquals(302, send(a).status.toInt())
            for (origin in listOf(b, a.replace("https:", "http:"), a.replace("://", "://user@"))) {
                assertThrows(TransportException.Failed::class.java) { send(origin) }
                assertThrows(TransportException.Failed::class.java) { socket(origin.replace("http", "ws")) }
            }
            val closed = CountDownLatch(1)
            val peer = object : WebSocketListener() {
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = closed.countDown()
            }
            origins.first.enqueue(MockResponse.Builder().webSocketUpgrade(peer).build())
            val handle = socket(a.replace("https:", "wss:"))
            try {
                assertTrue(opened.await(5, TimeUnit.SECONDS))
                assertEquals(2, origins.first.requestCount)
                assertEquals(0, origins.second.requestCount)
            } finally {
                handle.closeSocket()
                assertTrue(closed.await(5, TimeUnit.SECONDS))
            }
        }
    }
}

package com.memrynote.app.seams

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.SocketHandle
import com.memrynote.core.SocketListener
import com.memrynote.core.TransportException
import java.lang.ref.PhantomReference
import java.lang.ref.ReferenceQueue
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.concurrent.ConcurrentHashMap
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

internal class SocketConnection(
    private val listener: SocketListener,
    private val emitter: CoreEventEmitter,
    private val log: Log = Log.transport,
    private val onFinished: (SocketConnection) -> Unit = {}
) : WebSocketListener() {
    private val lock = Any()
    private var finished = false
    private var open = false
    private var abandoned = false
    private var initiatedCode: UShort? = null
    private var webSocket: WebSocket? = null
    private var reaperCleanup: (() -> Unit)? = null

    fun attach(socket: WebSocket, cleanup: () -> Unit) {
        val pendingAction: PendingAction
        var alreadyFinished = false
        synchronized(lock) {
            webSocket = socket
            if (finished || abandoned) {
                alreadyFinished = true
            } else {
                reaperCleanup = cleanup
            }
            pendingAction =
                when {
                    abandoned -> PendingAction.Cancel
                    initiatedCode != null -> PendingAction.Close(initiatedCode ?: NORMAL_CLOSURE_CODE)
                    else -> PendingAction.None
                }
        }
        if (alreadyFinished) {
            cleanup()
        }
        when (pendingAction) {
            PendingAction.Cancel -> socket.cancel()
            is PendingAction.Close -> socket.close(pendingAction.code.toInt(), null)
            PendingAction.None -> Unit
        }
    }

    fun send(payload: ByteArray) {
        val ws: WebSocket?
        val closedCode: UShort?
        synchronized(lock) {
            if (finished || abandoned) {
                closedCode = initiatedCode ?: 0u
                ws = null
            } else {
                closedCode = null
                ws = webSocket
            }
        }
        if (closedCode != null) {
            throw TransportException.SocketClosed(closedCode, "the socket is closed")
        }
        val socket = ws ?: throw TransportException.SocketClosed(0u, "the socket is closed")
        val text = decodeStrictUtf8(payload)
        val queued =
            if (text != null) {
                socket.send(text)
            } else {
                socket.send(payload.toByteString())
            }
        if (!queued) {
            val cleanup: (() -> Unit)?
            val shouldReport =
                synchronized(lock) {
                    if (finished || abandoned) {
                        cleanup = null
                        false
                    } else {
                        finished = true
                        open = false
                        cleanup = reaperCleanup
                        reaperCleanup = null
                        true
                    }
                }
            if (shouldReport) {
                cleanup?.invoke()
                onFinished(this)
                log.error("realtime socket failed", LogDetail.Status(0))
                listener.onError(TransportException.Failed("the socket refused a frame"))
                emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
            }
        }
    }

    fun closeSocket() {
        val ws: WebSocket?
        synchronized(lock) {
            if (finished || abandoned) return
            if (initiatedCode == null) {
                initiatedCode = NORMAL_CLOSURE_CODE
            }
            ws = webSocket
        }
        ws?.close(NORMAL_CLOSURE_CODE.toInt(), null)
    }

    fun closeForBackground(code: UShort): Boolean {
        val ws: WebSocket?
        val cleanup: (() -> Unit)?
        synchronized(lock) {
            if (finished || abandoned) return false
            finished = true
            open = false
            initiatedCode = code
            ws = webSocket
            cleanup = reaperCleanup
            reaperCleanup = null
        }
        cleanup?.invoke()
        onFinished(this)
        ws?.close(code.toInt(), null)
        log.notice("realtime socket closed", LogDetail.Status(code.toInt()))
        listener.onClosed(code, "the app left the foreground")
        emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
        return true
    }

    fun abandon() {
        val ws: WebSocket?
        synchronized(lock) {
            if (finished || abandoned) return
            abandoned = true
            finished = true
            open = false
            ws = webSocket
            reaperCleanup = null
        }
        onFinished(this)
        ws?.cancel()
    }

    override fun onOpen(webSocket: WebSocket, response: Response) {
        val shouldReport =
            synchronized(lock) {
                if (finished || abandoned || open) {
                    false
                } else {
                    this.webSocket = webSocket
                    open = true
                    true
                }
            }
        if (!shouldReport) return
        log.info("realtime socket opened")
        listener.onOpen()
        emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
        val active = synchronized(lock) { !finished && !abandoned }
        if (!active) return
        listener.onMessage(text.toByteArray(Charsets.UTF_8))
        emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        val active = synchronized(lock) { !finished && !abandoned }
        if (!active) return
        listener.onMessage(bytes.toByteArray())
        emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(code, null)
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        val reportCode: UShort
        val cleanup: (() -> Unit)?
        synchronized(lock) {
            if (finished || abandoned) return
            finished = true
            open = false
            reportCode = initiatedCode ?: clampCode(code)
            cleanup = reaperCleanup
            reaperCleanup = null
        }
        cleanup?.invoke()
        onFinished(this)
        log.notice("realtime socket closed", LogDetail.Status(reportCode.toInt()))
        listener.onClosed(reportCode, reason)
        emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        val closedByUs: UShort?
        val cleanup: (() -> Unit)?
        synchronized(lock) {
            if (finished || abandoned) return
            finished = true
            open = false
            closedByUs = initiatedCode
            cleanup = reaperCleanup
            reaperCleanup = null
        }
        cleanup?.invoke()
        onFinished(this)

        if (closedByUs != null) {
            log.notice("realtime socket closed", LogDetail.Status(closedByUs.toInt()))
            listener.onClosed(closedByUs, "the socket ended")
            emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
            return
        }

        val status = response?.code
        val error =
            if (status != null && status != HTTP_SWITCHING_PROTOCOLS) {
                TransportException.HandshakeRejected(clampCode(status))
            } else {
                TransportErrors.map(t, 0UL, cancelledByCaller = false)
            }
        logFailure(log, error, status ?: 0)
        listener.onError(error)
        emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
    }

    private sealed interface PendingAction {
        data object None : PendingAction

        data object Cancel : PendingAction

        data class Close(val code: UShort) : PendingAction
    }

    companion object {
        private const val NORMAL_CLOSURE_CODE: UShort = 1000u
        private const val HTTP_SWITCHING_PROTOCOLS = 101
    }
}

private fun clampCode(code: Int): UShort = code.coerceIn(0, UShort.MAX_VALUE.toInt()).toUShort()

private fun logFailure(log: Log, error: TransportException, status: Int) {
    val isDrop =
        when (error) {
            is TransportException.Offline,
            is TransportException.Timeout,
            is TransportException.Cancelled -> true

            is TransportException.Tls,
            is TransportException.Failed,
            is TransportException.SocketClosed,
            is TransportException.HandshakeRejected -> false
        }
    if (isDrop) {
        log.notice("realtime socket dropped", LogDetail.Status(status))
    } else {
        log.error("realtime socket failed", LogDetail.Status(status))
    }
}

internal fun decodeStrictUtf8(bytes: ByteArray): String? = try {
    Charsets.UTF_8
        .newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes))
        .toString()
} catch (_: CharacterCodingException) {
    null
}

internal class SocketHandleRef(private val connection: SocketConnection) : SocketHandle {
    override fun send(payload: ByteArray) = connection.send(payload)

    override fun closeSocket() = connection.closeSocket()
}

internal object SocketReaper {
    private const val THREAD_NAME = "memry-socket-reaper"

    private class HandlePhantom(
        referent: SocketHandleRef,
        queue: ReferenceQueue<SocketHandleRef>,
        val connection: SocketConnection
    ) : PhantomReference<SocketHandleRef>(referent, queue)

    private val queue = ReferenceQueue<SocketHandleRef>()
    private val active = ConcurrentHashMap.newKeySet<HandlePhantom>()

    init {
        val thread =
            Thread(
                {
                    while (true) {
                        val ref =
                            try {
                                queue.remove()
                            } catch (_: InterruptedException) {
                                null
                            }
                        val entry = ref as? HandlePhantom
                        if (entry != null) {
                            val removed = active.remove(entry)
                            entry.clear()
                            if (removed) {
                                entry.connection.abandon()
                            }
                        }
                    }
                },
                THREAD_NAME
            )
        thread.isDaemon = true
        thread.start()
    }

    fun register(handle: SocketHandleRef, connection: SocketConnection): () -> Unit {
        val entry = HandlePhantom(handle, queue, connection)
        active.add(entry)
        return {
            active.remove(entry)
            entry.clear()
        }
    }
}

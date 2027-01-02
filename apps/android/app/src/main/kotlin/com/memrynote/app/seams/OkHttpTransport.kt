package com.memrynote.app.seams

import com.memrynote.app.BuildConfig
import com.memrynote.app.core.CoreEventEmitter
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.core.AppPhase
import com.memrynote.core.HttpRequest
import com.memrynote.core.HttpResponse
import com.memrynote.core.SocketHandle
import com.memrynote.core.SocketListener
import com.memrynote.core.SocketRequest
import com.memrynote.core.Transport
import com.memrynote.core.TransportException
import java.io.IOException
import java.io.InterruptedIOException
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionSpec
import okhttp3.CookieJar
import okhttp3.Headers
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

class OkHttpTransport(
    private val emitter: CoreEventEmitter,
    private val exchangeHold: ExchangeHold = ExchangeHold.None,
    private val base: OkHttpClient = defaultClient(),
    private val log: Log = Log.transport,
    private val origin: String? = null
) : Transport {
    private val socketsLock = Any()
    private val liveSockets = mutableListOf<WeakReference<SocketConnection>>()

    override suspend fun send(request: HttpRequest): HttpResponse {
        val url =
            request.url.toHttpUrlOrNull()
                ?: throw TransportException.Failed("the request URL could not be parsed")

        checkDestination(url, request.headers)
        val okRequest = buildHttpRequest(url, request)
        val timeoutMs = request.timeoutMs.coerceAtMost(Long.MAX_VALUE.toULong()).toLong()
        val call =
            base.newBuilder()
                .callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                .build()
                .newCall(okRequest)

        val release = exchangeHold.begin()
        val startedNanos = System.nanoTime()
        val cancelledByCaller = AtomicBoolean(false)
        try {
            return executeCall(call, startedNanos, cancelledByCaller)
        } catch (e: CancellationException) {
            throw TransportErrors.map(e, elapsedMsSince(startedNanos), cancelledByCaller = true)
        } finally {
            release()
        }
    }

    override fun openSocket(request: SocketRequest, listener: SocketListener): SocketHandle {
        // OkHttp's HttpUrl parses HTTP(S); the core supplies WS(S) for the upgrade.
        val address = when {
            request.url.startsWith("wss://") -> "https://" + request.url.removePrefix("wss://")
            request.url.startsWith("ws://") -> "http://" + request.url.removePrefix("ws://")
            origin == null -> request.url
            else -> throw TransportException.Failed("expected a WebSocket URL")
        }
        val url = address.toHttpUrlOrNull()
            ?: throw TransportException.Failed("the socket URL could not be parsed")
        checkDestination(url, request.headers)

        val builder = Request.Builder().url(url)
        for ((name, value) in request.headers) {
            builder.header(name.lowercase(Locale.ROOT), value)
        }
        val connection =
            SocketConnection(
                listener = listener,
                emitter = emitter,
                log = log,
                onFinished = ::removeSocket
            )
        registerSocket(connection)
        val webSocket = base.newWebSocket(builder.build(), connection)
        val handle = SocketHandleRef(connection)
        val cleanup = SocketReaper.register(handle, connection)
        connection.attach(webSocket, cleanup)
        log.info("realtime socket opening")
        return handle
    }

    private fun checkDestination(url: okhttp3.HttpUrl, headers: Map<String, String>) {
        val target = origin ?: return
        val actual = url.newBuilder().encodedPath("/").query(null).fragment(null).build()
        if (actual != target.toHttpUrlOrNull() || url.fragment != null ||
            headers.keys.any { it.equals("Host", true) }
        ) {
            throw TransportException.Failed("unexpected sync destination")
        }
    }

    fun phaseChanged(phase: AppPhase) {
        when (phase) {
            AppPhase.BACKGROUND,
            AppPhase.EXPIRING -> {
                val snapshot = snapshotAndPruneSockets()
                var closed = 0
                for (connection in snapshot) {
                    if (connection.closeForBackground(BACKGROUND_CLOSE_CODE.toUShort())) {
                        closed += 1
                    }
                }
                if (closed > 0) {
                    log.notice("realtime sockets closed for background", LogDetail.Count(closed))
                }
            }

            AppPhase.FOREGROUND -> Unit
        }
    }

    private suspend fun executeCall(call: Call, startedNanos: Long, cancelledByCaller: AtomicBoolean): HttpResponse =
        suspendCancellableCoroutine { cont ->
            cont.invokeOnCancellation {
                cancelledByCaller.set(true)
                call.cancel()
            }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        val elapsedMs = elapsedMsSince(startedNanos)
                        val mapped = TransportErrors.map(e, elapsedMs, cancelledByCaller.get())
                        if (cont.isActive) {
                            cont.resumeWithException(mapped)
                        }
                    }

                    override fun onResponse(call: Call, response: Response) {
                        response.use { res ->
                            val status = res.code.coerceIn(0, UShort.MAX_VALUE.toInt()).toUShort()
                            val headers = normalizeHeaders(res.headers)
                            val body = readBodyOrFail(res, call, startedNanos, cancelledByCaller, cont) ?: return
                            val elapsedMs = elapsedMsSince(startedNanos)
                            log.info("http exchange completed", LogDetail.Status(res.code))
                            log.debug("http exchange elapsed", LogDetail.Milliseconds(elapsedMs.toLong()))
                            if (cont.isActive) {
                                cont.resume(HttpResponse(status = status, headers = headers, body = body))
                            }
                        }
                    }
                }
            )
        }

    private fun readBodyOrFail(
        response: Response,
        call: Call,
        startedNanos: Long,
        cancelledByCaller: AtomicBoolean,
        cont: kotlinx.coroutines.CancellableContinuation<HttpResponse>
    ): ByteArray? = try {
        response.body.bytes()
    } catch (_: InterruptedIOException) {
        val mapped =
            if (cancelledByCaller.get()) {
                TransportException.Cancelled()
            } else {
                TransportException.Timeout(elapsedMsSince(startedNanos))
            }
        if (cont.isActive) {
            cont.resumeWithException(mapped)
        }
        null
    } catch (_: IOException) {
        val mapped =
            when {
                cancelledByCaller.get() -> TransportException.Cancelled()
                call.isCanceled() -> TransportException.Timeout(elapsedMsSince(startedNanos))
                else -> TransportException.Failed("the response body could not be buffered")
            }
        if (cont.isActive) {
            cont.resumeWithException(mapped)
        }
        null
    } catch (_: OutOfMemoryError) {
        if (cont.isActive) {
            cont.resumeWithException(TransportException.Failed("the response body could not be buffered"))
        }
        null
    }

    private fun buildHttpRequest(url: okhttp3.HttpUrl, request: HttpRequest): Request {
        val builder = Request.Builder().url(url)
        for ((name, value) in request.headers) {
            builder.header(name.lowercase(Locale.ROOT), value)
        }
        val requestBody = request.body
        val body =
            when {
                requestBody != null -> requestBody.toRequestBody(null)
                requiresRequestBody(request.method) -> ByteArray(0).toRequestBody(null)
                else -> null
            }
        return try {
            builder.method(request.method, body).build()
        } catch (_: IllegalArgumentException) {
            throw TransportException.Failed("the request could not be built")
        }
    }

    private fun registerSocket(connection: SocketConnection) {
        synchronized(socketsLock) {
            liveSockets.removeAll { it.get() == null }
            liveSockets.add(WeakReference(connection))
        }
    }

    private fun removeSocket(connection: SocketConnection) {
        synchronized(socketsLock) {
            liveSockets.removeAll { ref ->
                val target = ref.get()
                target == null || target === connection
            }
        }
    }

    private fun snapshotAndPruneSockets(): List<SocketConnection> = synchronized(socketsLock) {
        val result = ArrayList<SocketConnection>(liveSockets.size)
        val iterator = liveSockets.iterator()
        while (iterator.hasNext()) {
            val target = iterator.next().get()
            if (target == null) {
                iterator.remove()
            } else {
                result.add(target)
            }
        }
        result
    }

    companion object {
        const val BACKGROUND_CLOSE_CODE = 1001
        private const val NANOS_PER_MILLISECOND = 1_000_000L

        fun defaultClient(): OkHttpClient {
            val specs =
                if (BuildConfig.DEBUG) {
                    listOf(ConnectionSpec.MODERN_TLS, ConnectionSpec.CLEARTEXT)
                } else {
                    listOf(ConnectionSpec.MODERN_TLS)
                }
            return OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .cache(null)
                .cookieJar(CookieJar.NO_COOKIES)
                .connectTimeout(0, TimeUnit.MILLISECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .writeTimeout(0, TimeUnit.MILLISECONDS)
                .callTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(0, TimeUnit.MILLISECONDS)
                .connectionSpecs(specs)
                .build()
        }

        private fun normalizeHeaders(headers: Headers): Map<String, String> {
            val grouped = LinkedHashMap<String, MutableList<String>>(headers.size)
            for (i in 0 until headers.size) {
                val name = headers.name(i).lowercase(Locale.ROOT)
                grouped.getOrPut(name) { mutableListOf() }.add(headers.value(i))
            }
            return grouped.mapValues { (_, values) -> values.joinToString(", ") }
        }

        private fun requiresRequestBody(method: String): Boolean =
            method == "POST" || method == "PUT" || method == "PATCH" || method == "PROPPATCH" || method == "REPORT"

        private fun elapsedMsSince(startedNanos: Long): ULong {
            val delta = (System.nanoTime() - startedNanos).coerceAtLeast(0L)
            return (delta / NANOS_PER_MILLISECOND).toULong()
        }
    }
}

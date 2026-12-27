package com.memrynote.app.seams

import com.memrynote.core.TransportException
import java.io.InterruptedIOException
import java.net.SocketException
import java.net.UnknownHostException
import java.net.UnknownServiceException
import java.security.cert.CertificateException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLKeyException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLProtocolException
import kotlinx.coroutines.CancellationException
import okhttp3.internal.http2.ConnectionShutdownException

object TransportErrors {
    private const val MAX_CAUSE_DEPTH = 32

    fun map(t: Throwable, elapsedMs: ULong, cancelledByCaller: Boolean): TransportException = when {
        t is TransportException -> t
        cancelledByCaller || t is CancellationException -> TransportException.Cancelled()
        t is InterruptedIOException -> TransportException.Timeout(elapsedMs)
        isOffline(t) -> TransportException.Offline()
        isTls(t) -> TransportException.Tls("TLS failure ${simpleName(t)}")
        else -> TransportException.Failed(simpleName(t))
    }

    private fun isOffline(t: Throwable): Boolean = t is UnknownHostException ||
        t is SocketException ||
        t is ConnectionShutdownException

    private fun isTls(t: Throwable): Boolean = t is SSLHandshakeException ||
        t is SSLPeerUnverifiedException ||
        t is SSLKeyException ||
        t is SSLProtocolException ||
        t is UnknownServiceException ||
        hasCertificateCause(t)

    private fun hasCertificateCause(t: Throwable): Boolean {
        var current: Throwable? = t
        var depth = 0
        while (current != null && depth < MAX_CAUSE_DEPTH) {
            if (current is CertificateException) return true
            val next = current.cause
            if (next === current) break
            current = next
            depth += 1
        }
        return false
    }

    private fun simpleName(t: Throwable): String = t::class.java.simpleName.ifEmpty { "Throwable" }
}

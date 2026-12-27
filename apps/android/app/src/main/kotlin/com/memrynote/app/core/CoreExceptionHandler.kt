package com.memrynote.app.core

import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.BackgroundException
import com.memrynote.core.CaptureException
import com.memrynote.core.CborException
import com.memrynote.core.CompressException
import com.memrynote.core.CrdtException
import com.memrynote.core.CryptoException
import com.memrynote.core.LinkingException
import com.memrynote.core.ManifestException
import com.memrynote.core.NotificationException
import com.memrynote.core.PropertyWriteException
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SemanticException
import com.memrynote.core.StorageException
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlin.coroutines.CoroutineContext
import kotlin.reflect.KClass
import kotlinx.coroutines.CoroutineExceptionHandler

/**
 * Intercepts uncaught core exceptions on app and store scopes so their
 * payload-bearing [Throwable.message] never reaches logcat through the default
 * uncaught exception handler. Non-core throwables rethrow to the default handler.
 */
fun coreExceptionHandler(
    mapping: () -> ErrorMapping,
    log: Log = Log.core,
    fallback: (CoroutineContext, Throwable) -> Unit = ::rethrowToDefaultHandler
): CoroutineExceptionHandler = CoroutineExceptionHandler { context, throwable ->
    if (isCoreException(throwable)) {
        val code = mapping().userFacing(throwable).code
        log.fault("uncaught core error", LogDetail.Code(code))
    } else {
        fallback(context, throwable)
    }
}

private val coreExceptionFamilies: List<KClass<out Throwable>> =
    listOf(
        CryptoException::class,
        RecoveryException::class,
        CborException::class,
        CompressException::class,
        CrdtException::class,
        ApiException::class,
        AuthException::class,
        LinkingException::class,
        SyncException::class,
        SecureStoreException::class,
        StorageException::class,
        TransportException::class,
        CaptureException::class,
        NotificationException::class,
        BackgroundException::class,
        PropertyWriteException::class,
        ManifestException::class,
        SemanticException::class
    )

internal fun isCoreException(throwable: Throwable): Boolean = coreExceptionFamilies.any { it.isInstance(throwable) }

private fun rethrowToDefaultHandler(
    @Suppress("UNUSED_PARAMETER", "UnusedParameter") context: CoroutineContext,
    throwable: Throwable
) {
    val thread = Thread.currentThread()
    val handler = thread.uncaughtExceptionHandler
    if (handler != null) {
        handler.uncaughtException(thread, throwable)
    } else {
        throw throwable
    }
}

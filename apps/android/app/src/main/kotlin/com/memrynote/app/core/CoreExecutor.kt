package com.memrynote.app.core

import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/**
 * The shell's single path into the Rust core.
 *
 * Blocking core calls run in submission order on one dedicated thread.
 * UniFFI suspend methods run on a bounded IO dispatcher under [NonCancellable]
 * so a cancelled caller never aborts an in-flight Rust future mid-await.
 */
class CoreExecutor(
    threadName: String = DEFAULT_THREAD_NAME,
    private val awaitDispatcher: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(AWAIT_PARALLELISM)
) {
    private val executor: ExecutorService =
        Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, threadName).apply { isDaemon = true }
        }

    suspend fun <T> run(work: () -> T): T {
        val callerJob = coroutineContext[Job]
        if (callerJob != null && !callerJob.isActive) {
            throw CancellationException("CoreExecutor.run cancelled before enqueue")
        }
        return suspendCoroutine { continuation ->
            executor.execute {
                if (callerJob != null && !callerJob.isActive) {
                    continuation.resumeWithException(
                        CancellationException("CoreExecutor.run cancelled while queued")
                    )
                } else {
                    continuation.resumeWith(runCatching(work))
                }
            }
        }
    }

    suspend fun <T> await(call: suspend () -> T): T {
        coroutineContext.ensureActive()
        return withContext(NonCancellable + awaitDispatcher) {
            call()
        }
    }

    /**
     * Submits best-effort fire-and-forget teardown work to the dedicated core thread
     * without depending on a caller coroutine scope that may already be cancelling.
     */
    fun enqueue(work: () -> Unit) {
        executor.execute(work)
    }

    companion object {
        private const val DEFAULT_THREAD_NAME = "memry-core-executor"
        private const val AWAIT_PARALLELISM = 8
    }
}

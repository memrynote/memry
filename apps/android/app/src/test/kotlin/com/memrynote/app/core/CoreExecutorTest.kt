package com.memrynote.app.core

import com.memrynote.app.testing.MainDispatcherRule
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class CoreExecutorTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun runsBlockingCallsInSubmissionOrderOnDedicatedThread() = runBlocking {
        val executor = CoreExecutor(threadName = "test-core-order")
        val callerThread = Thread.currentThread().name
        val threadNames = Collections.synchronizedList(mutableListOf<String>())
        val serialOrder = Collections.synchronizedList(mutableListOf<Int>())

        val seqGate = CountDownLatch(1)
        val seqFirstStarted = CountDownLatch(1)
        val a =
            async(Dispatchers.Default) {
                executor.run {
                    seqFirstStarted.countDown()
                    seqGate.await(5, TimeUnit.SECONDS)
                    threadNames.add(Thread.currentThread().name)
                    serialOrder.add(1)
                }
            }
        assertTrue(seqFirstStarted.await(5, TimeUnit.SECONDS))
        val b =
            launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
                executor.run {
                    threadNames.add(Thread.currentThread().name)
                    serialOrder.add(2)
                }
            }
        val c =
            launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
                executor.run {
                    threadNames.add(Thread.currentThread().name)
                    serialOrder.add(3)
                }
            }
        seqGate.countDown()
        a.await()
        b.join()
        c.join()

        assertEquals(listOf(1, 2, 3), serialOrder)
        assertEquals(3, threadNames.size)
        assertTrue(threadNames.all { it == "test-core-order" })
        assertNotEquals(callerThread, threadNames.first())
    }

    @Test
    fun cancelledWhileQueuedNeverRunsWork() = runBlocking {
        val executor = CoreExecutor(threadName = "test-core-cancel-queued")
        val blockerStarted = CountDownLatch(1)
        val releaseBlocker = CountDownLatch(1)
        val queuedRan = AtomicBoolean(false)
        var caughtCancel = false

        val blocker =
            launch(Dispatchers.Default) {
                executor.run {
                    blockerStarted.countDown()
                    releaseBlocker.await(5, TimeUnit.SECONDS)
                }
            }
        assertTrue(blockerStarted.await(5, TimeUnit.SECONDS))

        val queued =
            launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
                try {
                    executor.run {
                        queuedRan.set(true)
                        "never"
                    }
                } catch (_: CancellationException) {
                    caughtCancel = true
                }
            }

        queued.cancel()
        releaseBlocker.countDown()
        blocker.join()
        queued.join()

        assertFalse(queuedRan.get())
        assertTrue(caughtCancel)
    }

    @Test
    fun cancelledMidWorkRunsToCompletionAndReturnsValue() = runBlocking {
        val executor = CoreExecutor(threadName = "test-core-cancel-mid")
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        var delivered: String? = null

        val job =
            launch(Dispatchers.Default) {
                delivered =
                    executor.run {
                        started.countDown()
                        release.await(5, TimeUnit.SECONDS)
                        "completed"
                    }
            }

        assertTrue(started.await(5, TimeUnit.SECONDS))
        job.cancel()
        release.countDown()
        job.join()

        assertEquals("completed", delivered)
    }

    @Test
    fun awaitCancelledMidCallStillCompletesAndDoesNotBlockSerialThread() = runBlocking {
        val executor = CoreExecutor(threadName = "test-core-await")
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val completed = CountDownLatch(1)

        val job =
            launch(Dispatchers.Default) {
                executor.await {
                    started.countDown()
                    while (release.count > 0) {
                        delay(10)
                    }
                    completed.countDown()
                }
            }

        assertTrue(started.await(5, TimeUnit.SECONDS))

        // Serial thread remains free while await is suspended.
        val serialResult = executor.run { "serial-free" }
        assertEquals("serial-free", serialResult)

        job.cancel()
        release.countDown()
        assertTrue(completed.await(5, TimeUnit.SECONDS))
        job.join()
    }
}

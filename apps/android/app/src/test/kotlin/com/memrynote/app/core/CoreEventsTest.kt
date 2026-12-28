package com.memrynote.app.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreEventsTest {
    @Test
    fun keepsNewest256WhenBufferOverflows() = runTest {
        val hub = CoreEvents()
        for (i in 0 until 300) {
            hub.emitter.emit(CoreEvent(CoreEventTopic.STORAGE, CoreEventScope.Document("doc-$i")))
        }
        hub.finish()

        val stream = hub.consume()
        assertNotNull(stream)
        val received = stream!!.toList()

        assertEquals(CoreEvents.BUFFER_CAPACITY, received.size)
        val expectedIds = (44 until 300).map { "doc-$it" }
        assertEquals(expectedIds, received.map { (it.scope as CoreEventScope.Document).id })
    }

    @Test
    fun secondConsumeReturnsNull() {
        val hub = CoreEvents()

        assertNotNull(hub.consume())
        assertNull(hub.consume())
    }

    @Test
    fun emitAfterFinishIsDroppedWhileBufferedEventsDeliver() = runTest {
        val hub = CoreEvents()
        hub.emitter.emit(CoreEvent(CoreEventTopic.SECURE_STORE_LOCKED))
        hub.finish()
        hub.emitter.emit(CoreEvent(CoreEventTopic.REACHABILITY))

        val received = hub.consume()!!.toList()
        assertEquals(listOf(CoreEvent(CoreEventTopic.SECURE_STORE_LOCKED)), received)
    }

    @Test
    fun concurrentEmitsFromEightThreadsLoseNothingUnderCapacity() = runTest {
        val hub = CoreEvents()
        val threadCount = 8
        val perThread = 20
        val startGate = CountDownLatch(1)
        val doneGate = CountDownLatch(threadCount)

        for (t in 0 until threadCount) {
            thread(start = true) {
                startGate.await(5, TimeUnit.SECONDS)
                for (i in 0 until perThread) {
                    hub.emitter.emit(
                        CoreEvent(CoreEventTopic.REALTIME_SOCKET, CoreEventScope.Vault("t$t-$i"))
                    )
                }
                doneGate.countDown()
            }
        }

        startGate.countDown()
        assertTrue(doneGate.await(5, TimeUnit.SECONDS))
        hub.finish()

        val received = hub.consume()!!.toList()
        assertEquals(threadCount * perThread, received.size)
        assertEquals(threadCount * perThread, received.toSet().size)
    }
}

package com.memrynote.app.features.sync

import com.memrynote.core.SyncPhase
import com.memrynote.core.SyncProgress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncRelaysTest {
    @Test
    fun progressRelayEnqueuesWithoutBlockingCallerAndDeliversInOrder() {
        val pending = mutableListOf<() -> Unit>()
        val delivered = mutableListOf<SyncProgress>()
        val relay =
            SyncProgressRelay(
                receive = { delivered.add(it) },
                dispatch = { block -> pending.add(block) }
            )

        val returned = CountDownLatch(1)
        val worker =
            Thread {
                relay.progress(SyncProgress(phase = SyncPhase.RECORDS, completed = 7UL, total = 94UL))
                relay.progress(SyncProgress(phase = SyncPhase.BODIES, completed = 3UL, total = 94UL))
                returned.countDown()
            }
        worker.start()

        assertTrue(returned.await(5, TimeUnit.SECONDS))
        assertTrue("relay must enqueue rather than execute synchronously", delivered.isEmpty())
        assertEquals(2, pending.size)

        pending.forEach { it() }
        assertEquals(
            listOf(
                SyncProgress(phase = SyncPhase.RECORDS, completed = 7UL, total = 94UL),
                SyncProgress(phase = SyncPhase.BODIES, completed = 3UL, total = 94UL)
            ),
            delivered
        )
    }

    @Test
    fun realtimeRelayForwardsChangesAvailable() {
        var calls = 0
        val relay = RealtimeRelay(receive = { calls += 1 })
        relay.changesAvailable()
        relay.changesAvailable()
        assertEquals(2, calls)
    }
}

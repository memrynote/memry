package com.memrynote.app.seams

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExchangeHoldTest {
    private class DummyOwner : LifecycleOwner {
        override val lifecycle: Lifecycle = LifecycleRegistry.createUnsafe(this)
    }

    private class ManualScheduler {
        var nextId = 0
        val scheduled = mutableListOf<Triple<Int, Long, () -> Unit>>()
        val cancelled = mutableSetOf<Int>()

        fun schedule(delayMs: Long, block: () -> Unit): Cancellable {
            val id = nextId++
            scheduled.add(Triple(id, delayMs, block))
            return Cancellable { cancelled.add(id) }
        }

        fun runPending() {
            val copy = scheduled.toList()
            for ((id, _, block) in copy) {
                if (id !in cancelled) {
                    cancelled.add(id)
                    block()
                }
            }
        }
    }

    @Test
    fun startsOnStopWithInFlightRequestAndStopsAtZeroOrForeground() {
        var foreground = true
        var starts = 0
        var stops = 0
        val scheduler = ManualScheduler()
        val owner = DummyOwner()
        val hold =
            ProcessExchangeHold(
                startService = { starts += 1 },
                stopService = { stops += 1 },
                isForeground = { foreground },
                scheduler = scheduler::schedule
            )

        // Foreground begin does not start the service.
        val release1 = hold.begin()
        val release2 = hold.begin()
        assertEquals(0, starts)

        // Leaving foreground with requests in flight starts the service once.
        foreground = false
        hold.onStop(owner)
        assertEquals(1, starts)
        assertEquals(0, stops)
        assertEquals(1, scheduler.scheduled.size)
        assertEquals(ProcessExchangeHold.DEFAULT_CAP_MS, scheduler.scheduled[0].second)

        // First release keeps service running; duplicate release is a no-op.
        release1()
        release1()
        assertEquals(0, stops)

        // Final release stops the service.
        release2()
        assertEquals(1, stops)

        // Returning to foreground with nothing running does not double-stop.
        foreground = true
        hold.onStart(owner)
        assertEquals(1, stops)

        // Stopping with zero in-flight does not start the service.
        foreground = false
        hold.onStop(owner)
        assertEquals(1, starts)

        // Background begin starts service; returning to foreground stops it.
        val release3 = hold.begin()
        assertEquals(2, starts)
        foreground = true
        hold.onStart(owner)
        assertEquals(2, stops)
        release3()
        assertEquals(2, stops)
    }

    @Test
    fun stopsAtCapAndSurvivesIllegalStateException() {
        var foreground = false
        var starts = 0
        var stops = 0
        var failStart = false
        val scheduler = ManualScheduler()
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val hold =
            ProcessExchangeHold(
                startService = {
                    if (failStart) throw IllegalStateException("background start denied")
                    starts += 1
                },
                stopService = { stops += 1 },
                isForeground = { foreground },
                scheduler = scheduler::schedule,
                capMs = 30_000L,
                log = Log.capturing { level, line -> logs.add(level to line) }
            )

        val release = hold.begin()
        assertEquals(1, starts)
        assertEquals(0, stops)

        // Cap fires before request completes -> service stops.
        scheduler.runPending()
        assertEquals(1, stops)

        // Request later releases cleanly without double-stopping.
        release()
        assertEquals(1, stops)

        // IllegalStateException from startService is caught and logged.
        failStart = true
        val releaseFailed = hold.begin()
        assertEquals(1, starts)
        assertEquals(listOf(LogLevel.NOTICE to "exchange hold unavailable"), logs)
        releaseFailed()
        assertEquals(1, stops)

        // A later call once startService works again can acquire the hold.
        failStart = false
        val releaseNext = hold.begin()
        assertEquals(2, starts)
        releaseNext()
        assertEquals(2, stops)
        assertTrue(logs.size == 1)
    }
}

package com.memrynote.app.app

import com.memrynote.app.core.CoreEvent
import com.memrynote.app.core.CoreEventTopic
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.ThisDevice
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ShellStateTest {
    private val mapping =
        ErrorMapping(
            strings = ErrorStrings { id, args -> "res:$id(${args.joinToString(",")})" },
            device = ThisDevice(isTablet = false),
            log = Log.capturing { _, _ -> }
        )

    @Test
    fun probesOnLockedAndForegroundDrainsOtherTopicsAndPublishesNoticeOnlyWhileLocked() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        var probeResult = SecureStoreAvailability.LOCKED
        var probeCalls = 0
        val shell =
            ShellState(
                probe = {
                    probeCalls += 1
                    probeResult
                },
                mapping = mapping,
                probeDispatcher = dispatcher,
                log = Log.capturing { _, _ -> }
            )

        assertEquals(SecureStoreAvailability.UNDETERMINED, shell.secureStore.value)
        assertNull(shell.secureStoreNotice.value)

        val consumer = async(dispatcher) { shell.consume() }
        advanceUntilIdle()

        // Non-probing topics are drained without calling the probe.
        shell.emitter.emit(CoreEvent(CoreEventTopic.STORAGE))
        shell.emitter.emit(CoreEvent(CoreEventTopic.CAPTURE_PERMISSION))
        shell.emitter.emit(CoreEvent(CoreEventTopic.REALTIME_SOCKET))
        shell.emitter.emit(CoreEvent(CoreEventTopic.REACHABILITY))
        advanceUntilIdle()
        assertEquals(0, probeCalls)

        // Locked hint triggers probe and shows notice.
        shell.emitter.emit(CoreEvent(CoreEventTopic.SECURE_STORE_LOCKED))
        advanceUntilIdle()
        assertEquals(1, probeCalls)
        assertEquals(SecureStoreAvailability.LOCKED, shell.secureStore.value)
        assertNotNull(shell.secureStoreNotice.value)
        assertEquals(ErrorCode("secureStore.locked"), shell.secureStoreNotice.value?.code)

        // Foreground return re-probes; readable clears the notice.
        probeResult = SecureStoreAvailability.READABLE
        shell.foregrounded()
        advanceUntilIdle()
        assertEquals(2, probeCalls)
        assertEquals(SecureStoreAvailability.READABLE, shell.secureStore.value)
        assertNull(shell.secureStoreNotice.value)

        shell.finish()
        advanceUntilIdle()
        assertEquals(ShellState.Outcome.FINISHED, consumer.await())
    }

    @Test
    fun secondConsumerLogsFaultAndReturnsUnavailable() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val shell =
            ShellState(
                probe = { SecureStoreAvailability.UNDETERMINED },
                mapping = mapping,
                probeDispatcher = dispatcher,
                log = Log.capturing { level, line -> logs.add(level to line) }
            )

        var firstOutcome: ShellState.Outcome? = null
        val first = launch(dispatcher) { firstOutcome = shell.consume() }
        advanceUntilIdle()

        val secondOutcome = shell.consume()
        assertEquals(ShellState.Outcome.UNAVAILABLE, secondOutcome)
        assertTrue(
            logs.any {
                it == (LogLevel.FAULT to "the event hub was already consumed, so this instance publishes nothing")
            }
        )

        first.cancel()
        first.join()
        assertEquals(ShellState.Outcome.CANCELLED, firstOutcome)
    }
}

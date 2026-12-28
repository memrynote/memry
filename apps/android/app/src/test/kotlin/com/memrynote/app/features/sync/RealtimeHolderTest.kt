package com.memrynote.app.features.sync

import com.memrynote.app.core.LogLevel
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.AppPhase
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeHolderTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun runsOnlyInForegroundWhenNotPendingStopsOnBackgroundAndRequestsSyncOnceOnTerminal() =
        runTest(mainDispatcherRule.dispatcher) {
            val filler = FakeVaultFilling()
            val sessions = mutableListOf<FakeRealtimeSession>()
            var nextReturn: Boolean? = null
            filler.realtimeFn = {
                val fixed = nextReturn
                val session =
                    if (fixed != null) {
                        FakeRealtimeSession { fixed }
                    } else {
                        FakeRealtimeSession()
                    }
                sessions.add(session)
                session
            }

            val phase = MutableStateFlow(AppPhase.FOREGROUND)
            val firstSyncPending = MutableStateFlow(true)
            val logs = mutableListOf<Pair<LogLevel, String>>()
            var syncRequests = 0

            val holder =
                RealtimeHolder(
                    filler = filler,
                    requestSync = { syncRequests += 1 },
                    phase = phase,
                    firstSyncPending = firstSyncPending,
                    scope = this,
                    log = capturingLog(logs)
                )
            holder.start()
            runCurrent()

            // First sync still pending -> no socket opened yet.
            assertEquals(0, sessions.size)

            // First sync finishes in foreground -> opens one socket.
            firstSyncPending.value = false
            runCurrent()
            assertEquals(1, sessions.size)
            assertEquals(1, sessions[0].runCount)
            assertEquals(0, syncRequests)

            // Leaving foreground calls stop() cleanly without reopening.
            phase.value = AppPhase.BACKGROUND
            advanceUntilIdle()
            assertEquals(1, sessions[0].stopCount)
            assertEquals(1, sessions.size)

            // Returning to foreground opens a new session; terminal true logs and asks for one pass, no rerun.
            nextReturn = true
            phase.value = AppPhase.FOREGROUND
            advanceUntilIdle()
            assertEquals(2, sessions.size)
            assertEquals(1, syncRequests)
            assertTrue(logs.contains(LogLevel.NOTICE to "realtime socket stopped for good"))

            // Non-terminal false return (e.g. 401) asks for nothing and does not reopen until next foreground.
            nextReturn = false
            phase.value = AppPhase.BACKGROUND
            runCurrent()
            phase.value = AppPhase.FOREGROUND
            advanceUntilIdle()
            assertEquals(3, sessions.size)
            assertEquals(1, syncRequests)

            holder.close()
        }
}

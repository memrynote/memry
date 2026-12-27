package com.memrynote.app.features.sync

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.core.telemetry.TelemetryResult
import com.memrynote.app.core.telemetry.TelemetrySurface
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SyncTelemetryTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun tracksPassCompletedAndPassFailedEvents() = runTest(mainDispatcherRule.dispatcher) {
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = capturingLog(logs))

        syncTelemetry.passCompleted(emptySyncPassSummary(pulled = 5u, pushed = 2u, pending = 1u), durationMs = 320L)
        syncTelemetry.passCompleted(emptySyncPassSummary(pulled = 1u, rejected = 2u, pending = 2u), durationMs = 180L)
        syncTelemetry.passFailed(CancellationException("ignored"), durationMs = 50L)
        syncTelemetry.passFailed(
            SyncException.Api(ApiException.Status(400u, "VALIDATION_ERROR", "detail")),
            durationMs = 95L
        )
        advanceUntilIdle()

        val events = telemetry.pending()
        val completed = events.filter { it.name == TelemetryEventName.SYNC_RUN_COMPLETED }
        assertEquals(2, completed.size)
        assertEquals(TelemetryResult.SUCCESS, completed[0].result)
        assertEquals(7.0, completed[0].metrics?.itemCount)
        assertEquals(1.0, completed[0].metrics?.queueCount)
        assertEquals("record", completed[0].dimensions?.get("transport"))
        assertEquals(TelemetryResult.FAILED, completed[1].result)

        val errors = events.filter { it.name == TelemetryEventName.SYNC_ERROR }
        assertEquals(1, errors.size)
        assertEquals(400, errors[0].failure?.httpStatus)
        assertEquals("VALIDATION_ERROR", errors[0].failure?.serverCode)
        assertEquals(false, errors[0].failure?.retryable)
        assertTrue(logs.any { it.second.contains("sync pass failed with status [status=400]") })
    }

    @Test
    fun tracksBootstrapPartialLogAndVaultOpened() = runTest(mainDispatcherRule.dispatcher) {
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = capturingLog(logs))

        syncTelemetry.bootstrapInteractive(
            emptyFirstSyncSummary(
                metadataApplied = 10u,
                recordPackEntries = 20u,
                reconcilePulled = 5u,
                bodiesOwed = 12u,
                metadataCorrupt = 1u,
                bodiesStopped = 2u,
                elevated = true
            ),
            durationMs = 1500L
        )
        syncTelemetry.vaultOpened(syncs = true)
        syncTelemetry.vaultOpened(syncs = false)
        advanceUntilIdle()

        val events = telemetry.pending()
        val bootstrap = events.single { it.name == TelemetryEventName.SYNC_BOOTSTRAP }
        assertEquals(TelemetrySurface.SYNC, bootstrap.surface)
        assertEquals("interactive", bootstrap.action)
        assertEquals("vault_download", bootstrap.source)
        assertEquals(35.0, bootstrap.metrics?.itemCount)
        assertEquals(12.0, bootstrap.metrics?.queueCount)
        assertTrue(
            logs.any {
                it.first == LogLevel.NOTICE &&
                    it.second.startsWith("first sync partial [") &&
                    it.second.contains("metadata_corrupt_attempts=1") &&
                    it.second.contains("bodies_stopped=2") &&
                    it.second.contains("elevated=1")
            }
        )
        assertEquals(1, events.count { it.name == TelemetryEventName.SYNC_ENABLED })
    }

    @Test
    fun mapsFailureStatusAndValidatesServerCodeGrammar() {
        val statusOk =
            SyncTelemetry.failure(
                SyncException.Api(ApiException.Status(503u, "SERVER_BUSY_2", "ignored")),
                retryable = true
            )
        assertEquals(503, statusOk.httpStatus)
        assertEquals("SERVER_BUSY_2", statusOk.serverCode)
        assertEquals(true, statusOk.retryable)

        val statusOutOfRange = SyncTelemetry.failure(ApiException.Status(99u, "OK", "d"), retryable = false)
        assertNull(statusOutOfRange.httpStatus)
        assertEquals("OK", statusOutOfRange.serverCode)

        val auth401 = SyncTelemetry.failure(AuthException.Api(ApiException.Unauthorized("AUTH_BAD", "d")), false)
        assertEquals(401, auth401.httpStatus)
        assertEquals("AUTH_BAD", auth401.serverCode)

        val pay402 =
            SyncTelemetry.failure(
                SyncException.Api(ApiException.PaymentRequired("SYNC_VAULT_LIMIT_EXCEEDED", "d")),
                false
            )
        assertEquals(402, pay402.httpStatus)
        assertEquals("SYNC_VAULT_LIMIT_EXCEEDED", pay402.serverCode)

        val rate429 = SyncTelemetry.failure(ApiException.RateLimited(30UL, "slow down"), true)
        assertEquals(429, rate429.httpStatus)
        assertNull(rate429.serverCode)

        val transport = SyncTelemetry.failure(
            SyncException.Api(ApiException.Transport(TransportException.Offline())),
            true
        )
        assertNull(transport.httpStatus)
        assertNull(transport.serverCode)

        // Server code grammar: ^[A-Z][A-Z0-9_]{0,63}$
        assertEquals("A", ErrorMapping.serverCode("A"))
        assertEquals("A".repeat(64), ErrorMapping.serverCode("A".repeat(64)))
        assertNull(ErrorMapping.serverCode(""))
        assertNull(ErrorMapping.serverCode("lowercase"))
        assertNull(ErrorMapping.serverCode("1LEADING_DIGIT"))
        assertNull(ErrorMapping.serverCode("HAS-HYPHEN"))
        assertNull(ErrorMapping.serverCode("A".repeat(65)))
        assertFalse(SyncTelemetry.failure(ApiException.Status(400u, "bad_code", "d"), false).serverCode != null)
    }
}

package com.memrynote.app.features.sync

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.VaultPlanFullException
import com.memrynote.app.core.telemetry.TelemetryEventName
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.ApiException
import com.memrynote.core.AttachmentFetchSummary
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.AttachmentRefusal
import com.memrynote.core.BodyDrainSummary
import com.memrynote.core.BodyFetchSummary
import com.memrynote.core.FirstSyncSummary
import com.memrynote.core.InboxAttachmentSyncSummary
import com.memrynote.core.InboxFileAttachment
import com.memrynote.core.QueuedAttachmentNews
import com.memrynote.core.Reachable
import com.memrynote.core.RealtimeListener
import com.memrynote.core.SyncException
import com.memrynote.core.SyncPassSummary
import com.memrynote.core.SyncProgressListener
import com.memrynote.core.VaultRealtime
import com.memrynote.core.VaultSyncInterface
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CoreVaultFillingTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class StubVaultSync : VaultSyncInterface {
        var complete = true
        var pending = 3u
        var bodyResult = BodyFetchSummary(updates = 0u, baselines = 0u, stopped = false)
        var drainResult = emptyDrainSummary()
        var syncNowFn: suspend () -> SyncPassSummary = { emptySyncPassSummary() }

        override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary = bodyResult

        override suspend fun firstSync(progress: SyncProgressListener?): FirstSyncSummary = emptyFirstSyncSummary()

        override fun isFirstSyncComplete(): Boolean = complete

        override fun pendingChanges(): UInt = pending

        override suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary =
            AttachmentFetchSummary(downloaded = false, deferred = false, bytes = 0UL, localPath = null)

        override suspend fun fetchNoteManifests(noteId: String): UInt = 0u

        override suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary =
            AttachmentRedriveSummary(downloaded = 0u, deferred = 0u, failed = 0u, remaining = 0u)

        override suspend fun detachAttachment(noteId: String, attachmentId: String) = Unit

        override suspend fun uploadAttachment(
            noteId: String,
            filename: String,
            mimeType: String,
            bytes: ByteArray
        ): String = "att"

        override suspend fun drainBodies(progress: SyncProgressListener?): BodyDrainSummary = drainResult

        override suspend fun attachInboxFile(
            itemId: String,
            noteId: String,
            filename: String,
            mimeType: String
        ): InboxFileAttachment = InboxFileAttachment("att", filename)

        override suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary =
            InboxAttachmentSyncSummary(uploaded = 0u, downloaded = 0u, deferred = 0u, failed = 0u, released = 0u)

        override suspend fun syncNow(): SyncPassSummary = syncNowFn()

        override fun realtime(listener: RealtimeListener): VaultRealtime = error("unused in JVM test")
    }

    @Test
    fun fetchNoteBodyAndDrainEmitBodyLandedAndIndexRequestedOnlyWhenContentArrives() =
        runTest(mainDispatcherRule.dispatcher) {
            val stub = StubVaultSync()
            val signals = VaultSignals()
            val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
            val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog())
            val filling =
                CoreVaultFilling(
                    sync = stub,
                    executor = CoreExecutor(awaitDispatcher = mainDispatcherRule.dispatcher),
                    signals = signals,
                    telemetry = syncTelemetry,
                    refusals = AttachmentRefusals(),
                    vaultId = "v1",
                    vaultName = "Work",
                    elapsedMs = { 100L },
                    progressDispatch = { it() }
                )

            var bodyEvents = 0
            var indexEvents = 0
            val j1 =
                backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                    signals.bodyLanded.collect { bodyEvents += 1 }
                }
            val j2 =
                backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                    signals.indexRequested.collect { indexEvents += 1 }
                }

            stub.bodyResult = BodyFetchSummary(updates = 0u, baselines = 0u, stopped = false)
            filling.fetchNoteBody("n1")
            advanceUntilIdle()
            assertEquals(0, bodyEvents)
            assertEquals(0, indexEvents)

            stub.bodyResult = BodyFetchSummary(updates = 2u, baselines = 0u, stopped = false)
            filling.fetchNoteBody("n1")
            advanceUntilIdle()
            assertEquals(1, bodyEvents)
            assertEquals(1, indexEvents)

            stub.bodyResult = BodyFetchSummary(updates = 0u, baselines = 1u, stopped = false)
            filling.fetchNoteBody("n2")
            advanceUntilIdle()
            assertEquals(2, bodyEvents)
            assertEquals(2, indexEvents)

            stub.drainResult = emptyDrainSummary(documents = 0u, remaining = 5u)
            filling.drainBodies {}
            advanceUntilIdle()
            assertEquals(2, bodyEvents)

            stub.drainResult = emptyDrainSummary(documents = 4u, remaining = 1u)
            filling.drainBodies {}
            advanceUntilIdle()
            assertEquals(3, bodyEvents)
            assertEquals(3, indexEvents)

            j1.cancel()
            j2.cancel()
        }

    @Test
    fun syncNowAbsorbsAttachmentRefusalsEmitsSuccessAndNamesVaultPlanFull() = runTest(mainDispatcherRule.dispatcher) {
        val stub = StubVaultSync()
        val signals = VaultSignals()
        val refusals = AttachmentRefusals()
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog())
        var now = 1000L
        val filling =
            CoreVaultFilling(
                sync = stub,
                executor = CoreExecutor(awaitDispatcher = mainDispatcherRule.dispatcher),
                signals = signals,
                telemetry = syncTelemetry,
                refusals = refusals,
                vaultId = "v1",
                vaultName = "Work",
                elapsedMs = { now },
                progressDispatch = { it() }
            )
        var succeededSignals = 0
        val job =
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                signals.syncPassSucceeded.collect { succeededSignals += 1 }
            }

        val refusal = QueuedAttachmentNews.Refused("att-1", "note-1", "Trip", AttachmentRefusal.STORAGE_FULL, 413u)
        stub.syncNowFn = {
            now = 1250L
            SyncPassSummary(2u, 0u, 1u, 1u, 0u, 0u, listOf(refusal))
        }
        filling.syncNow()
        advanceUntilIdle()
        assertEquals(1, succeededSignals)
        assertEquals("att-1", refusals.shown("v1")?.attachmentId)
        assertNull(refusals.shown("v2"))

        stub.syncNowFn = {
            now = 1400L
            throw SyncException.Api(ApiException.PaymentRequired("SYNC_VAULT_LIMIT_EXCEEDED", "full"))
        }
        try {
            filling.syncNow()
            fail("expected VaultPlanFullException")
        } catch (error: VaultPlanFullException) {
            assertEquals("Work", error.vaultName)
        }
        advanceUntilIdle()

        val events = telemetry.pending()
        assertTrue(events.any { it.name == TelemetryEventName.SYNC_RUN_COMPLETED })
        assertTrue(events.any { it.name == TelemetryEventName.SYNC_ERROR })
        job.cancel()
    }
}

package com.memrynote.app.features.sync

import com.memrynote.app.core.LogLevel
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.AttachmentFailureReason
import com.memrynote.core.AttachmentRedriveFailure
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.InboxAttachmentSyncSummary
import com.memrynote.core.Reachable
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AttachmentRedriverTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun downloadPathAndFetchStateFollowMeteredPolicyTable() {
        assertEquals(Reachable.OFFLINE, AttachmentDownload.ALWAYS.backgroundPath(Reachable.OFFLINE))
        assertEquals(Reachable.WIFI, AttachmentDownload.ALWAYS.backgroundPath(Reachable.CELLULAR))
        assertEquals(Reachable.WIFI, AttachmentDownload.ALWAYS.backgroundPath(Reachable.WIFI))

        assertEquals(Reachable.OFFLINE, AttachmentDownload.WIFI.backgroundPath(Reachable.OFFLINE))
        assertEquals(Reachable.CELLULAR, AttachmentDownload.WIFI.backgroundPath(Reachable.CELLULAR))
        assertEquals(Reachable.WIFI, AttachmentDownload.WIFI.backgroundPath(Reachable.WIFI))

        assertEquals(Reachable.OFFLINE, AttachmentDownload.NEVER.backgroundPath(Reachable.OFFLINE))
        assertEquals(Reachable.OFFLINE, AttachmentDownload.NEVER.backgroundPath(Reachable.CELLULAR))
        assertEquals(Reachable.OFFLINE, AttachmentDownload.NEVER.backgroundPath(Reachable.WIFI))

        assertEquals(Reachable.OFFLINE, AttachmentDownload.openedPath(Reachable.OFFLINE))
        assertEquals(Reachable.WIFI, AttachmentDownload.openedPath(Reachable.CELLULAR))
        assertEquals(Reachable.WIFI, AttachmentDownload.openedPath(Reachable.WIFI))

        val mapping = testErrorMapping()
        assertFalse(AttachmentFetchState.Downloading.asksOnSync)
        assertTrue(AttachmentFetchState.Failed(mapping.userFacing(TransportException.Offline())).asksOnSync)
        assertFalse(AttachmentFetchState.Failed(mapping.userFacing(SyncException.AttachmentCorrupt("x"))).asksOnSync)
        assertFalse(AttachmentFetchState.Failed(mapping.userFacing(SyncException.AttachmentUnverified("d"))).asksOnSync)
    }

    @Test
    fun skipsOfflineAndRespectsNeverForNoteAttachmentsWhileSyncingInbox() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val signals = VaultSignals()
        val logs = mutableListOf<Pair<LogLevel, String>>()
        var currentPath = Reachable.OFFLINE
        var setting = AttachmentDownload.WIFI
        var syncRequests = 0
        val notePaths = mutableListOf<Reachable>()
        val inboxPaths = mutableListOf<Reachable>()

        filler.redriveAttachmentsFn = { path ->
            notePaths.add(path)
            AttachmentRedriveSummary(0u, 0u, 0u, 0u)
        }
        filler.syncInboxAttachmentsFn = { path ->
            inboxPaths.add(path)
            InboxAttachmentSyncSummary(uploaded = 1u, downloaded = 2u, deferred = 1u, failed = 0u, released = 0u)
        }
        val redriver =
            AttachmentRedriver(
                filler = filler,
                reachability = { currentPath },
                downloadSetting = { setting },
                requestSync = { syncRequests += 1 },
                signals = signals,
                mapping = testErrorMapping(),
                log = capturingLog(logs)
            )
        var inboxDownloaded = 0
        val job =
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                signals.inboxFilesDownloaded.collect { inboxDownloaded += 1 }
            }

        redriver.redrive()
        assertTrue(notePaths.isEmpty())
        assertTrue(inboxPaths.isEmpty())

        currentPath = Reachable.CELLULAR
        setting = AttachmentDownload.NEVER
        redriver.redrive()
        advanceUntilIdle()
        assertTrue(notePaths.isEmpty())
        assertEquals(listOf(Reachable.CELLULAR), inboxPaths)
        assertEquals(1, syncRequests)
        assertEquals(1, inboxDownloaded)
        job.cancel()
    }

    @Test
    fun preventsOverlapDistinguishesDeferredFromFailuresAndHandlesLocked() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val signals = VaultSignals()
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val notePaths = mutableListOf<Reachable>()
        val gate = CompletableDeferred<Unit>()
        var blockFirst = true

        filler.redriveAttachmentsFn = { path ->
            notePaths.add(path)
            if (blockFirst) {
                blockFirst = false
                gate.await()
            }
            AttachmentRedriveSummary(
                downloaded = 2u,
                deferred = 3u,
                failed = 1u,
                remaining = 0u,
                failures = listOf(AttachmentRedriveFailure(reason = AttachmentFailureReason.NOT_FOUND, count = 1u))
            )
        }
        val redriver =
            AttachmentRedriver(
                filler = filler,
                reachability = { Reachable.WIFI },
                downloadSetting = { AttachmentDownload.WIFI },
                requestSync = {},
                signals = signals,
                mapping = testErrorMapping(),
                log = capturingLog(logs)
            )
        var attachmentLanded = 0
        val job =
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                signals.attachmentLanded.collect { attachmentLanded += 1 }
            }

        val first = launch { redriver.redrive() }
        advanceUntilIdle()
        val second = launch { redriver.redrive() }
        advanceUntilIdle()
        gate.complete(Unit)
        first.join()
        second.join()
        advanceUntilIdle()

        assertEquals(listOf(Reachable.WIFI), notePaths)
        assertEquals(1, attachmentLanded)
        assertTrue(logs.any { it == (LogLevel.ERROR to "attachment redrive failed [code=attachmentRedrive.notFound]") })
        assertFalse(logs.any { it.second.contains("deferred") })

        logs.clear()
        filler.redriveAttachmentsFn = { throw SyncException.Locked() }
        filler.syncInboxAttachmentsFn = { throw SyncException.Locked() }
        redriver.redrive()
        assertTrue(logs.contains(LogLevel.INFO to "attachment redrive waits for unlock"))
        assertTrue(logs.contains(LogLevel.INFO to "inbox file sync waits for unlock"))
        assertTrue(logs.none { it.first == LogLevel.ERROR })
        job.cancel()
    }
}

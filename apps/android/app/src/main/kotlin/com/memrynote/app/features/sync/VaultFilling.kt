package com.memrynote.app.features.sync

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.VaultPlanFullException
import com.memrynote.core.AttachmentFetchSummary
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.BodyDrainSummary
import com.memrynote.core.BodyFetchSummary
import com.memrynote.core.FirstSyncSummary
import com.memrynote.core.InboxAttachmentSyncSummary
import com.memrynote.core.InboxFileAttachment
import com.memrynote.core.Reachable
import com.memrynote.core.SyncPassSummary
import com.memrynote.core.SyncProgress
import com.memrynote.core.VaultRealtime
import com.memrynote.core.VaultSync
import com.memrynote.core.VaultSyncInterface
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

interface VaultRealtimeSession {
    suspend fun run(): Boolean

    fun stop()
}

class CoreVaultRealtimeSession(private val realtime: VaultRealtime, private val executor: CoreExecutor) :
    VaultRealtimeSession {
    override suspend fun run(): Boolean = executor.await { realtime.run() }

    override fun stop() {
        realtime.stop()
    }
}

// Pulls may overlap each other, but not a local edit that validated a byte range
// in a separate core read. CoreExecutor serializes only the blocking calls.
class VaultBodyAccess {
    private val admission = Mutex()
    private val pulls = MutableStateFlow(0)

    suspend fun <T> pull(block: suspend () -> T): T {
        admission.withLock { pulls.update { it + 1 } }
        return try {
            block()
        } finally {
            pulls.update { it - 1 }
        }
    }

    suspend fun <T> edit(block: suspend () -> T): T = admission.withLock {
        pulls.first { it == 0 }
        block()
    }
}

class VaultSignals {
    val bodies = VaultBodyAccess()

    private val _bodyLanded = signalFlow()
    val bodyLanded: SharedFlow<Unit> = _bodyLanded.asSharedFlow()

    private val _inboxFilesDownloaded = signalFlow()
    val inboxFilesDownloaded: SharedFlow<Unit> = _inboxFilesDownloaded.asSharedFlow()

    private val _attachmentLanded = signalFlow()
    val attachmentLanded: SharedFlow<Unit> = _attachmentLanded.asSharedFlow()

    private val _syncPassSucceeded = signalFlow()
    val syncPassSucceeded: SharedFlow<Unit> = _syncPassSucceeded.asSharedFlow()

    private val _indexRequested = signalFlow()
    val indexRequested: SharedFlow<Unit> = _indexRequested.asSharedFlow()

    fun emitBodyLanded() {
        _bodyLanded.tryEmit(Unit)
        _indexRequested.tryEmit(Unit)
    }

    fun emitInboxFilesDownloaded() {
        _inboxFilesDownloaded.tryEmit(Unit)
    }

    fun emitAttachmentLanded() {
        _attachmentLanded.tryEmit(Unit)
    }

    fun emitSyncPassSucceeded() {
        _syncPassSucceeded.tryEmit(Unit)
    }

    fun emitIndexRequested() {
        _indexRequested.tryEmit(Unit)
    }

    companion object {
        private fun signalFlow(): MutableSharedFlow<Unit> = MutableSharedFlow(
            extraBufferCapacity = 1,
            onBufferOverflow = BufferOverflow.DROP_OLDEST
        )
    }
}

@Suppress("TooManyFunctions")
interface VaultFilling : AutoCloseable {
    val signals: VaultSignals

    suspend fun isFirstSyncComplete(): Boolean

    suspend fun firstSync(progress: (SyncProgress) -> Unit): FirstSyncSummary

    suspend fun drainBodies(progress: (SyncProgress) -> Unit): BodyDrainSummary

    suspend fun fetchNoteBody(noteId: String): BodyFetchSummary

    suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary

    suspend fun fetchNoteManifests(noteId: String): UInt

    suspend fun detachAttachment(noteId: String, attachmentId: String)

    suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary

    suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary

    suspend fun attachInboxFile(itemId: String, noteId: String, filename: String, mimeType: String): InboxFileAttachment

    suspend fun syncNow(): SyncPassSummary

    suspend fun pendingChanges(): UInt

    fun realtime(onChanges: () -> Unit): VaultRealtimeSession?

    override fun close() = Unit
}

@Suppress("LongParameterList", "TooManyFunctions")
class CoreVaultFilling(
    private val sync: VaultSyncInterface,
    private val executor: CoreExecutor,
    override val signals: VaultSignals,
    private val telemetry: SyncTelemetry,
    private val refusals: AttachmentRefusals,
    private val vaultId: String,
    private val vaultName: String,
    private val elapsedMs: () -> Long = { System.nanoTime() / NANOS_PER_MILLI },
    private val progressDispatch: (() -> Unit) -> Unit = SyncProgressRelay.defaultMainDispatch()
) : VaultFilling {
    override suspend fun isFirstSyncComplete(): Boolean = executor.run { sync.isFirstSyncComplete() }

    override suspend fun firstSync(progress: (SyncProgress) -> Unit): FirstSyncSummary = signals.bodies.pull {
        executor.await { sync.firstSync(SyncProgressRelay(receive = progress, dispatch = progressDispatch)) }
    }

    override suspend fun drainBodies(progress: (SyncProgress) -> Unit): BodyDrainSummary {
        val round =
            signals.bodies.pull {
                executor.await {
                    sync.drainBodies(SyncProgressRelay(receive = progress, dispatch = progressDispatch))
                }
            }
        if (round.documents > 0u) {
            signals.emitBodyLanded()
        }
        return round
    }

    override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary {
        val summary = signals.bodies.pull { executor.await { sync.fetchNoteBody(noteId) } }
        if (summary.updates > 0u || summary.baselines > 0u) {
            signals.emitBodyLanded()
        }
        return summary
    }

    override suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary =
        executor.await { sync.fetchAttachment(attachmentId, reachable) }

    override suspend fun fetchNoteManifests(noteId: String): UInt = executor.await {
        sync.fetchNoteManifests(noteId)
    }

    override suspend fun detachAttachment(noteId: String, attachmentId: String) {
        executor.await { sync.detachAttachment(noteId, attachmentId) }
    }

    override suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary = executor.await {
        sync.redriveAttachments(reachable)
    }

    override suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary = executor.await {
        sync.syncInboxAttachments(reachable)
    }

    override suspend fun attachInboxFile(
        itemId: String,
        noteId: String,
        filename: String,
        mimeType: String
    ): InboxFileAttachment = executor.await {
        sync.attachInboxFile(itemId, noteId, filename, mimeType)
    }

    @Suppress("TooGenericExceptionCaught")
    override suspend fun syncNow(): SyncPassSummary {
        val started = elapsedMs()
        return try {
            val pass = signals.bodies.pull { executor.await { sync.syncNow() } }
            telemetry.passCompleted(pass, durationMs = elapsedMs() - started)
            refusals.absorb(pass.attachments, vaultId)
            signals.emitSyncPassSucceeded()
            pass
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            telemetry.passFailed(error, durationMs = elapsedMs() - started)
            throw VaultPlanFullException.naming(vaultName, error)
        }
    }

    override suspend fun pendingChanges(): UInt = executor.run { sync.pendingChanges() }

    override fun realtime(onChanges: () -> Unit): VaultRealtimeSession = CoreVaultRealtimeSession(
        realtime = sync.realtime(RealtimeRelay(receive = onChanges)),
        executor = executor
    )

    override fun close() {
        (sync as? VaultSync)?.close()
    }

    companion object {
        private const val NANOS_PER_MILLI = 1_000_000L
    }
}

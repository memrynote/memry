package com.memrynote.app.features.sync

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.ThisDevice
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryContext
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope

internal class MemoryTelemetryQueue : TelemetryQueueStorage {
    override fun load(): List<TelemetryEvent> = emptyList()

    override fun save(events: List<TelemetryEvent>) = Unit
}

internal fun testErrorMapping(log: Log = Log.capturing { _, _ -> }): ErrorMapping = ErrorMapping(
    strings =
        ErrorStrings { id, args ->
            if (args.isEmpty()) "res:$id" else "res:$id(${args.joinToString(",")})"
        },
    device = ThisDevice(isTablet = false),
    log = log
)

internal suspend fun startedTestTelemetry(scope: CoroutineScope, dispatcher: CoroutineDispatcher): Telemetry {
    val telemetry = Telemetry(store = MemoryTelemetryQueue(), scope = scope, dispatcher = dispatcher)
    telemetry.start(
        context =
            TelemetryContext(
                installId = "install-1",
                sessionId = "session-1",
                appVersion = "0.1.0",
                buildChannel = "debug",
                locale = "en-US",
                timezoneOffsetMinutes = 0,
                arch = "arm64"
            ),
        allowed = true,
        enabled = true,
        previousVersion = null
    )
    return telemetry
}

internal fun emptyFirstSyncSummary(
    metadataApplied: UInt = 0u,
    recordPackEntries: UInt = 0u,
    reconcilePulled: UInt = 0u,
    bodiesOwed: UInt = 0u,
    metadataCorrupt: UInt = 0u,
    bodiesStopped: UInt = 0u,
    elevated: Boolean = false
): FirstSyncSummary = FirstSyncSummary(
    refsRecorded = metadataApplied,
    tombstones = 0u,
    metadataApplied = metadataApplied,
    recordPackEntries = recordPackEntries,
    reconcilePulled = reconcilePulled,
    packBodiesSettled = 0u,
    bodiesOwed = bodiesOwed,
    metadataCorrupt = metadataCorrupt,
    bodies = 0u,
    updates = 0u,
    bodiesStopped = bodiesStopped,
    windowStartMs = 0L,
    elevated = elevated
)

internal fun emptySyncPassSummary(
    pulled: UInt = 0u,
    deleted: UInt = 0u,
    bodies: UInt = 0u,
    pushed: UInt = 0u,
    rejected: UInt = 0u,
    pending: UInt = 0u
): SyncPassSummary = SyncPassSummary(
    pulled = pulled,
    deleted = deleted,
    bodies = bodies,
    pushed = pushed,
    rejected = rejected,
    pending = pending
)

internal fun emptyDrainSummary(
    documents: UInt = 0u,
    remaining: UInt = 0u,
    requests: UInt = documents,
    elevated: Boolean = false
): BodyDrainSummary = BodyDrainSummary(
    documents = documents,
    requests = requests,
    remaining = remaining,
    elevated = elevated
)

internal class FakeRealtimeSession(
    private val onRun: suspend (FakeRealtimeSession) -> Boolean = { session ->
        session.stopped.await()
        false
    }
) : VaultRealtimeSession {
    val stopped = CompletableDeferred<Unit>()
    var runCount = 0
        private set
    var stopCount = 0
        private set

    override suspend fun run(): Boolean {
        runCount += 1
        return onRun(this)
    }

    override fun stop() {
        stopCount += 1
        stopped.complete(Unit)
    }
}

internal open class FakeVaultFilling(override val signals: VaultSignals = VaultSignals()) : VaultFilling {
    var isFirstSyncCompleteFn: suspend () -> Boolean = { true }
    var firstSyncFn: suspend ((SyncProgress) -> Unit) -> FirstSyncSummary = { emptyFirstSyncSummary() }
    var drainBodiesFn: suspend ((SyncProgress) -> Unit) -> BodyDrainSummary = { emptyDrainSummary() }
    var fetchNoteBodyFn: suspend (String) -> BodyFetchSummary = {
        BodyFetchSummary(updates = 0u, baselines = 0u, stopped = false)
    }
    var redriveAttachmentsFn: suspend (Reachable) -> AttachmentRedriveSummary = {
        AttachmentRedriveSummary(downloaded = 0u, deferred = 0u, failed = 0u, remaining = 0u)
    }
    var syncInboxAttachmentsFn: suspend (Reachable) -> InboxAttachmentSyncSummary = {
        InboxAttachmentSyncSummary(uploaded = 0u, downloaded = 0u, deferred = 0u, failed = 0u, released = 0u)
    }
    var syncNowFn: suspend () -> SyncPassSummary = { emptySyncPassSummary() }
    var pendingChangesFn: suspend () -> UInt = { 0u }
    var realtimeFn: ((() -> Unit) -> VaultRealtimeSession?) = { null }
    var closed = false

    override suspend fun isFirstSyncComplete(): Boolean = isFirstSyncCompleteFn()

    override suspend fun firstSync(progress: (SyncProgress) -> Unit): FirstSyncSummary = firstSyncFn(progress)

    override suspend fun drainBodies(progress: (SyncProgress) -> Unit): BodyDrainSummary = drainBodiesFn(progress)

    override suspend fun fetchNoteBody(noteId: String): BodyFetchSummary = fetchNoteBodyFn(noteId)

    override suspend fun fetchAttachment(attachmentId: String, reachable: Reachable): AttachmentFetchSummary =
        AttachmentFetchSummary(downloaded = false, deferred = false, bytes = 0UL, localPath = null)

    override suspend fun fetchNoteManifests(noteId: String): UInt = 0u

    override suspend fun detachAttachment(noteId: String, attachmentId: String) = Unit

    override suspend fun redriveAttachments(reachable: Reachable): AttachmentRedriveSummary =
        redriveAttachmentsFn(reachable)

    override suspend fun syncInboxAttachments(reachable: Reachable): InboxAttachmentSyncSummary =
        syncInboxAttachmentsFn(reachable)

    override suspend fun attachInboxFile(
        itemId: String,
        noteId: String,
        filename: String,
        mimeType: String
    ): InboxFileAttachment = InboxFileAttachment(attachmentId = "att-1", filename = filename)

    override suspend fun syncNow(): SyncPassSummary = syncNowFn()

    override suspend fun pendingChanges(): UInt = pendingChangesFn()

    override fun realtime(onChanges: () -> Unit): VaultRealtimeSession? = realtimeFn(onChanges)

    override fun close() {
        closed = true
    }
}

internal fun silentLog(): Log = Log.capturing { _, _ -> }

internal fun capturingLog(lines: MutableList<Pair<LogLevel, String>>): Log = Log.capturing { level, line ->
    lines.add(level to line)
}

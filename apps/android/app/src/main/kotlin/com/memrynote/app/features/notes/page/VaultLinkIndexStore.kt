package com.memrynote.app.features.notes.page

import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

@Suppress("TooManyFunctions")
class VaultLinkIndexStore(
    val vaultId: String? = null,
    private val scope: CoroutineScope,
    private val buildDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val storageLog: Log = Log.storage
) {
    private enum class TaskKind { FETCH, PUBLISH, PARTIAL_SEED }

    private data class AcquiredTask(val revision: Long, val deferred: Deferred<VaultLinkIndex?>, val kind: TaskKind)

    private val lock = Any()
    private val _state = MutableStateFlow(VaultLinkIndex.EMPTY)
    val state: StateFlow<VaultLinkIndex> = _state.asStateFlow()

    private var warm: VaultLinkIndex? = null
    private var notesLoaded: Boolean = false
    private var tagsLoaded: Boolean = false
    private var revision: Long = 0L
    private var inFlight: Deferred<VaultLinkIndex?>? = null
    private var inFlightRevision: Long = -1L
    private var inFlightKind: TaskKind = TaskKind.FETCH

    val current: VaultLinkIndex?
        get() = synchronized(lock) { warm }

    fun currentRevision(): Long = synchronized(lock) { revision }

    fun invalidate() {
        val toCancel =
            synchronized(lock) {
                revision += 1
                warm = null
                notesLoaded = false
                tagsLoaded = false
                clearInFlightLocked()
            }
        toCancel?.cancel()
    }

    fun clear() {
        val toCancel =
            synchronized(lock) {
                revision += 1
                warm = null
                notesLoaded = false
                tagsLoaded = false
                _state.value = VaultLinkIndex.EMPTY
                clearInFlightLocked()
            }
        toCancel?.cancel()
    }

    fun publish(notes: List<NoteSummary>, tags: List<TagSummary>, expectedRevision: Long? = null) {
        var previous: Deferred<VaultLinkIndex?>? = null
        var task: Deferred<VaultLinkIndex?>? = null
        synchronized(lock) {
            if (shouldSkipPublishLocked(notes, tags, expectedRevision)) return
            revision += 1
            val targetRevision = revision
            warm = null
            notesLoaded = false
            tagsLoaded = false
            previous = inFlight
            val created =
                scope.async(context = buildDispatcher, start = CoroutineStart.LAZY) {
                    val built = VaultLinkIndex.build(notes, tags)
                    commitIfCurrent(targetRevision, built, notesReady = true, tagsReady = true)
                }
            inFlight = created
            inFlightRevision = targetRevision
            inFlightKind = TaskKind.PUBLISH
            task = created
        }
        previous?.cancel()
        val active = task ?: return
        active.invokeOnCompletion { clearInFlightIfSame(active) }
        active.start()
    }

    internal fun seedAsync(notes: List<NoteSummary>, tags: List<TagSummary>) {
        val seedNotes = notes.isNotEmpty()
        val seedTags = tags.isNotEmpty()
        if (!seedNotes && !seedTags) return
        val task =
            synchronized(lock) {
                if (hasAnySeedOrWorkLocked()) {
                    null
                } else {
                    revision += 1
                    val targetRevision = revision
                    val created =
                        scope.async(context = buildDispatcher, start = CoroutineStart.LAZY) {
                            val built = VaultLinkIndex.build(notes, tags)
                            commitIfCurrent(targetRevision, built, notesReady = seedNotes, tagsReady = seedTags)
                        }
                    inFlight = created
                    inFlightRevision = targetRevision
                    inFlightKind = if (seedNotes && seedTags) TaskKind.PUBLISH else TaskKind.PARTIAL_SEED
                    created
                }
            }
        if (task != null) {
            task.invokeOnCompletion { clearInFlightIfSame(task) }
            task.start()
        }
    }

    internal fun seedSynchronously(notes: List<NoteSummary>, tags: List<TagSummary>) {
        val seedNotes = notes.isNotEmpty()
        val seedTags = tags.isNotEmpty()
        val built = VaultLinkIndex.build(notes, tags)
        val toCancel =
            synchronized(lock) {
                revision += 1
                notesLoaded = seedNotes
                tagsLoaded = seedTags
                warm = if (seedNotes && seedTags) built else null
                _state.value = built
                clearInFlightLocked()
            }
        toCancel?.cancel()
    }

    suspend fun load(reader: NotesReading, force: Boolean = false): VaultLinkIndex? {
        var mustForce = force
        var resolved: VaultLinkIndex? = null
        var done = false
        while (!done) {
            currentCoroutineContext().ensureActive()
            if (mustForce) {
                invalidate()
                mustForce = false
            }
            val cached = synchronized(lock) { warm }
            if (cached != null) {
                resolved = cached
                done = true
            } else {
                val acquired = acquireLoadTask(reader)
                val result = awaitShared(acquired.deferred)
                val finished =
                    acquired.kind != TaskKind.PARTIAL_SEED &&
                        (result != null || synchronized(lock) { revision == acquired.revision })
                if (finished) {
                    resolved = result
                    done = true
                }
            }
        }
        return resolved
    }

    private fun hasAnySeedOrWorkLocked(): Boolean = warm != null || notesLoaded || tagsLoaded || inFlight != null

    private fun shouldSkipPublishLocked(
        notes: List<NoteSummary>,
        tags: List<TagSummary>,
        expectedRevision: Long?
    ): Boolean {
        val stale = expectedRevision != null && revision != expectedRevision
        val existing = warm
        val unchanged = inFlight == null && existing != null && existing.notes == notes && existing.tags == tags
        return stale || unchanged
    }

    private fun acquireLoadTask(reader: NotesReading): AcquiredTask {
        var existingTask: AcquiredTask? = null
        var startRevision = 0L
        var fallback: VaultLinkIndex? = null
        var needNotes = true
        var needTags = true
        synchronized(lock) {
            startRevision = revision
            val active = if (inFlightRevision == startRevision) inFlight else null
            if (active != null) {
                existingTask = AcquiredTask(startRevision, active, inFlightKind)
            } else {
                fallback = warm ?: _state.value.takeIf { it !== VaultLinkIndex.EMPTY }
                needNotes = !notesLoaded
                needTags = !tagsLoaded
            }
        }
        existingTask?.let { return it }

        val candidate =
            scope.async(start = CoroutineStart.LAZY) {
                fetchAndBuild(reader, startRevision, fallback, needNotes, needTags)
            }
        candidate.invokeOnCompletion { clearInFlightIfSame(candidate) }

        var winner = AcquiredTask(startRevision, candidate, TaskKind.FETCH)
        var shouldStart = false
        synchronized(lock) {
            val active = if (inFlightRevision == startRevision) inFlight else null
            if (revision == startRevision && active != null) {
                winner = AcquiredTask(startRevision, active, inFlightKind)
            } else if (revision == startRevision) {
                inFlight = candidate
                inFlightRevision = startRevision
                inFlightKind = TaskKind.FETCH
                shouldStart = true
            }
        }
        if (shouldStart) candidate.start() else candidate.cancel()
        return winner
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun fetchAndBuild(
        reader: NotesReading,
        targetRevision: Long,
        fallback: VaultLinkIndex?,
        needNotes: Boolean,
        needTags: Boolean
    ): VaultLinkIndex? {
        var notesOk = !needNotes
        val notes =
            if (!needNotes) {
                fallback?.notes.orEmpty()
            } else {
                try {
                    notesOk = true
                    reader.list()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Throwable) {
                    storageLog.error("the vault's notes could not be listed for linking")
                    notesOk = false
                    emptyList()
                }
            }
        val tags =
            when {
                !isCurrentRevision(targetRevision) -> null
                !needTags -> fallback?.tags.orEmpty()
                else -> readTagsQuietly(reader)
            }
        return if (isCurrentRevision(targetRevision)) {
            val built = buildIndexOffMain(notes, tags, fallback)
            commitIfCurrent(targetRevision, built, notesReady = notesOk, tagsReady = tags != null)
        } else {
            null
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun readTagsQuietly(reader: NotesReading): List<TagSummary>? = try {
        reader.tags()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        storageLog.error("the vault's tag colours could not be read")
        null
    }

    private fun isCurrentRevision(targetRevision: Long): Boolean = synchronized(lock) { revision == targetRevision }

    private suspend fun buildIndexOffMain(
        notes: List<NoteSummary>,
        tags: List<TagSummary>?,
        fallback: VaultLinkIndex?
    ): VaultLinkIndex {
        val sameNotes = fallback != null && fallback.notes == notes
        val sameTags = fallback != null && tags != null && fallback.tags == tags
        return when {
            sameNotes && (tags == null || sameTags) -> fallback

            sameNotes && tags != null -> withContext(buildDispatcher) { fallback.replacingTags(tags) }

            fallback != null && (tags == null || sameTags) ->
                withContext(buildDispatcher) { fallback.replacingNotes(notes) }

            else -> withContext(buildDispatcher) { VaultLinkIndex.build(notes, tags.orEmpty()) }
        }
    }

    private fun commitIfCurrent(
        targetRevision: Long,
        built: VaultLinkIndex,
        notesReady: Boolean,
        tagsReady: Boolean
    ): VaultLinkIndex? = synchronized(lock) {
        if (revision != targetRevision) {
            null
        } else {
            notesLoaded = notesReady
            tagsLoaded = tagsReady
            warm = if (notesReady && tagsReady) built else null
            _state.value = built
            if (inFlightRevision == targetRevision) {
                inFlight = null
                inFlightRevision = -1L
            }
            built
        }
    }

    private fun clearInFlightLocked(): Deferred<VaultLinkIndex?>? {
        val previous = inFlight
        inFlight = null
        inFlightRevision = -1L
        return previous
    }

    private fun clearInFlightIfSame(deferred: Deferred<VaultLinkIndex?>) {
        synchronized(lock) {
            if (inFlight === deferred) {
                inFlight = null
                inFlightRevision = -1L
            }
        }
    }

    @Suppress("SwallowedException")
    private suspend fun awaitShared(deferred: Deferred<VaultLinkIndex?>): VaultLinkIndex? = try {
        deferred.await()
    } catch (_: CancellationException) {
        // Re-throw if this caller was cancelled; treat shared task cancellation from invalidate() as retryable.
        currentCoroutineContext().ensureActive()
        null
    }
}

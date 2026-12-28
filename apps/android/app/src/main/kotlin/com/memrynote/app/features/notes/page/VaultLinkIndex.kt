package com.memrynote.app.features.notes.page

import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagSummary
import java.util.Locale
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

private const val HASH_LOAD_NUMERATOR = 4
private const val HASH_LOAD_DENOMINATOR = 3

class VaultLinkIndex(
    val notes: List<NoteSummary>,
    val tags: List<TagSummary>,
    val titles: Set<String>,
    val paths: Set<String>,
    val tagColors: Map<String, String>,
    val tagNames: List<String>
) {
    val titleExists: ((String) -> Boolean)? =
        if (notes.isEmpty()) {
            null
        } else {
            { target ->
                WikiTargets.names(target, titles = titles, paths = paths) ||
                    JournalLink.dateFromWikiTarget(target) != null
            }
        }

    fun replacingNotes(notes: List<NoteSummary>): VaultLinkIndex {
        val (nextTitles, nextPaths) = buildNotes(notes)
        return VaultLinkIndex(
            notes = notes,
            tags = tags,
            titles = nextTitles,
            paths = nextPaths,
            tagColors = tagColors,
            tagNames = tagNames
        )
    }

    fun replacingTags(tags: List<TagSummary>): VaultLinkIndex {
        val (nextColors, nextNames) = buildTags(tags)
        return VaultLinkIndex(
            notes = notes,
            tags = tags,
            titles = titles,
            paths = paths,
            tagColors = nextColors,
            tagNames = nextNames
        )
    }

    companion object {
        val EMPTY: VaultLinkIndex =
            VaultLinkIndex(
                notes = emptyList(),
                tags = emptyList(),
                titles = emptySet(),
                paths = emptySet(),
                tagColors = emptyMap(),
                tagNames = emptyList()
            )

        fun build(notes: List<NoteSummary>, tags: List<TagSummary>): VaultLinkIndex {
            val (titles, paths) = buildNotes(notes)
            val (colors, names) = buildTags(tags)
            return VaultLinkIndex(
                notes = notes,
                tags = tags,
                titles = titles,
                paths = paths,
                tagColors = colors,
                tagNames = names
            )
        }

        internal fun pathKey(folderPath: String?, lowerTitle: String): String {
            val trimmed = folderPath?.trim('/').orEmpty()
            return if (trimmed.isEmpty()) lowerTitle else "${trimmed.lowercase(Locale.ROOT)}/$lowerTitle"
        }

        private fun hashCapacity(count: Int): Int = (count * HASH_LOAD_NUMERATOR) / HASH_LOAD_DENOMINATOR + 1

        private fun buildNotes(notes: List<NoteSummary>): Pair<Set<String>, Set<String>> {
            if (notes.isEmpty()) return emptySet<String>() to emptySet()
            val capacity = hashCapacity(notes.size)
            val titles = HashSet<String>(capacity)
            val paths = HashSet<String>(capacity)
            for (note in notes) {
                val lowerTitle = note.title.lowercase(Locale.ROOT)
                titles.add(lowerTitle)
                paths.add(pathKey(note.folderPath, lowerTitle))
            }
            return titles to paths
        }

        private fun buildTags(tags: List<TagSummary>): Pair<Map<String, String>, List<String>> {
            if (tags.isEmpty()) return emptyMap<String, String>() to emptyList()
            val colors = HashMap<String, String>(hashCapacity(tags.size))
            val names = ArrayList<String>(tags.size)
            for (tag in tags) {
                names.add(tag.name)
                val color = tag.color?.takeIf { it.isNotEmpty() } ?: continue
                colors[tag.name.lowercase(Locale.ROOT)] = color
            }
            return colors to names
        }
    }
}

@Suppress("TooManyFunctions")
class VaultLinkIndexStore(
    val vaultId: String? = null,
    private val scope: CoroutineScope,
    private val buildDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val storageLog: Log = Log.storage
) {
    private val lock = Any()
    private val _state = MutableStateFlow(VaultLinkIndex.EMPTY)
    val state: StateFlow<VaultLinkIndex> = _state.asStateFlow()

    private var warm: VaultLinkIndex? = null
    private var revision: Long = 0L
    private var inFlight: Deferred<VaultLinkIndex?>? = null
    private var inFlightRevision: Long = -1L

    val current: VaultLinkIndex?
        get() = synchronized(lock) { warm }

    fun invalidate() {
        val toCancel =
            synchronized(lock) {
                revision += 1
                warm = null
                val previous = inFlight
                inFlight = null
                inFlightRevision = -1L
                previous
            }
        toCancel?.cancel()
    }

    fun clear() {
        invalidate()
        _state.value = VaultLinkIndex.EMPTY
    }

    fun publish(notes: List<NoteSummary>, tags: List<TagSummary>) {
        val (toCancel, targetRevision) =
            synchronized(lock) {
                if (matchesWarmSnapshotLocked(notes, tags)) {
                    return
                }
                revision += 1
                val rev = revision
                val previous = inFlight
                inFlight = null
                inFlightRevision = rev
                previous to rev
            }
        toCancel?.cancel()
        val deferred =
            scope.async(context = buildDispatcher, start = CoroutineStart.LAZY) {
                val built = VaultLinkIndex.build(notes, tags)
                commitIfCurrent(targetRevision, built, cacheWarm = true)
            }
        startRegisteredTask(targetRevision, deferred)
    }

    suspend fun load(reader: NotesReading, force: Boolean = false): VaultLinkIndex? {
        var mustForce = force
        var resolved: VaultLinkIndex? = null
        var done = false
        while (!done) {
            currentCoroutineContext().ensureActive()
            val fallback = synchronized(lock) { warm ?: _state.value.takeIf { it !== VaultLinkIndex.EMPTY } }
            if (mustForce) {
                invalidate()
                mustForce = false
            }
            val cached = synchronized(lock) { warm }
            if (cached != null) {
                resolved = cached
                done = true
            } else {
                val (startRevision, task) = acquireLoadTask(reader, fallback)
                val result = awaitShared(task)
                if (result != null || synchronized(lock) { revision == startRevision }) {
                    resolved = result
                    done = true
                }
            }
        }
        return resolved
    }

    private fun matchesWarmSnapshotLocked(notes: List<NoteSummary>, tags: List<TagSummary>): Boolean {
        val existing = warm
        return inFlight == null && existing != null && existing.notes == notes && existing.tags == tags
    }

    private fun acquireLoadTask(
        reader: NotesReading,
        fallback: VaultLinkIndex?
    ): Pair<Long, Deferred<VaultLinkIndex?>> {
        val (startRevision, existing) =
            synchronized(lock) {
                revision to if (inFlightRevision == revision) inFlight else null
            }
        return startRevision to (existing ?: startFetchTask(reader, startRevision, fallback))
    }

    internal fun seedSynchronously(notes: List<NoteSummary>, tags: List<TagSummary>) {
        val built = VaultLinkIndex.build(notes, tags)
        val toCancel =
            synchronized(lock) {
                revision += 1
                val previous = inFlight
                inFlight = null
                inFlightRevision = -1L
                if (notes.isNotEmpty() && tags.isNotEmpty()) {
                    warm = built
                }
                previous
            }
        toCancel?.cancel()
        _state.value = built
    }

    private fun startFetchTask(
        reader: NotesReading,
        targetRevision: Long,
        fallback: VaultLinkIndex?
    ): Deferred<VaultLinkIndex?> {
        val deferred =
            scope.async(start = CoroutineStart.LAZY) {
                fetchAndBuild(reader, targetRevision, fallback)
            }
        startRegisteredTask(targetRevision, deferred)
        return deferred
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun fetchAndBuild(
        reader: NotesReading,
        targetRevision: Long,
        fallback: VaultLinkIndex?
    ): VaultLinkIndex? {
        var notesOk = true
        val notes =
            try {
                reader.list()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                storageLog.error("the vault's notes could not be listed for linking")
                notesOk = false
                emptyList()
            }
        val tags =
            if (isCurrentRevision(targetRevision)) {
                readTagsQuietly(reader)
            } else {
                null
            }
        return if (isCurrentRevision(targetRevision)) {
            val built = buildIndexOffMain(notes, tags, fallback)
            commitIfCurrent(targetRevision, built, cacheWarm = notesOk && tags != null)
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
    ): VaultLinkIndex = when {
        tags != null && fallback != null && fallback.notes == notes && fallback.tags == tags -> fallback
        tags != null -> withContext(buildDispatcher) { VaultLinkIndex.build(notes, tags) }
        fallback != null && fallback.notes == notes -> fallback
        fallback != null -> withContext(buildDispatcher) { fallback.replacingNotes(notes) }
        else -> withContext(buildDispatcher) { VaultLinkIndex.build(notes, emptyList()) }
    }

    private fun startRegisteredTask(targetRevision: Long, deferred: Deferred<VaultLinkIndex?>) {
        val shouldStart =
            synchronized(lock) {
                if (revision == targetRevision) {
                    inFlight = deferred
                    inFlightRevision = targetRevision
                    true
                } else {
                    false
                }
            }
        if (shouldStart) deferred.start() else deferred.cancel()
    }

    private fun commitIfCurrent(targetRevision: Long, built: VaultLinkIndex, cacheWarm: Boolean): VaultLinkIndex? {
        val committed =
            synchronized(lock) {
                if (revision != targetRevision) {
                    false
                } else {
                    if (cacheWarm) warm = built
                    if (inFlightRevision == targetRevision) {
                        inFlight = null
                        inFlightRevision = -1L
                    }
                    true
                }
            }
        if (!committed) return null
        _state.value = built
        return built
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

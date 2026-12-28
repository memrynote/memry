package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NoteExport
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.blocks.AttachmentIntegrityCache
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.NoteFile
import com.memrynote.core.NoteMetadata
import com.memrynote.core.NoteSummary
import com.memrynote.core.Reachable
import com.memrynote.core.ReviewComment
import com.memrynote.core.TableContent
import com.memrynote.core.TagSummary
import com.memrynote.core.TaskCard
import java.io.File
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

@Suppress("LongParameterList", "TooManyFunctions")
class NotePageStore(
    val route: NoteRoute,
    val reader: NotesReading,
    val filler: VaultFilling? = null,
    internal val reachability: (() -> Reachable)? = null,
    internal val imagesDir: File? = null,
    internal val integrityCache: AttachmentIntegrityCache = AttachmentIntegrityCache.shared,
    internal val mapping: () -> ErrorMapping,
    val scope: CoroutineScope,
    initialNotes: List<NoteSummary> = emptyList(),
    initialTags: List<TagSummary> = emptyList(),
    internal val storageLog: Log = Log.storage,
    internal val syncLog: Log = Log.sync
) {
    private val _phase = MutableStateFlow<NotePhase>(NotePhase.Loading)
    val phase: StateFlow<NotePhase> = _phase.asStateFlow()

    private val _fetch = MutableStateFlow<BodyFetch>(BodyFetch.Idle)
    val fetch: StateFlow<BodyFetch> = _fetch.asStateFlow()

    private val _file = MutableStateFlow<NoteFile?>(null)
    val file: StateFlow<NoteFile?> = _file.asStateFlow()

    private val _fileFetch = MutableStateFlow<BodyFetch>(BodyFetch.Idle)
    val fileFetch: StateFlow<BodyFetch> = _fileFetch.asStateFlow()

    private val _blocks = MutableStateFlow<List<Block>>(emptyList())
    val blocks: StateFlow<List<Block>> = _blocks.asStateFlow()

    private val _blocksRead = MutableStateFlow(false)
    val blocksRead: StateFlow<Boolean> = _blocksRead.asStateFlow()

    private val _blocksWalked = MutableStateFlow(false)
    val blocksWalked: StateFlow<Boolean> = _blocksWalked.asStateFlow()

    private val _tables = MutableStateFlow<Map<String, TableContent>>(emptyMap())
    val tables: StateFlow<Map<String, TableContent>> = _tables.asStateFlow()

    private val _attachments = MutableStateFlow<Map<String, BlockAttachment>>(emptyMap())
    val attachments: StateFlow<Map<String, BlockAttachment>> = _attachments.asStateFlow()

    private val _attachmentFetches = MutableStateFlow<Map<String, AttachmentFetchState>>(emptyMap())
    val attachmentFetches: StateFlow<Map<String, AttachmentFetchState>> = _attachmentFetches.asStateFlow()

    private val _attachmentReloadGeneration = MutableStateFlow(0)
    val attachmentReloadGeneration: StateFlow<Int> = _attachmentReloadGeneration.asStateFlow()

    private val _metadata = MutableStateFlow<NoteMetadata?>(null)
    val metadata: StateFlow<NoteMetadata?> = _metadata.asStateFlow()

    private val _comments = MutableStateFlow<List<ReviewComment>>(emptyList())
    val comments: StateFlow<List<ReviewComment>> = _comments.asStateFlow()

    private val _taskCards = MutableStateFlow<Map<String, TaskCard>>(emptyMap())
    val taskCards: StateFlow<Map<String, TaskCard>> = _taskCards.asStateFlow()

    private val _vaultNotes = MutableStateFlow<List<NoteSummary>>(emptyList())
    val vaultNotes: StateFlow<List<NoteSummary>> = _vaultNotes.asStateFlow()

    private val _tagColors = MutableStateFlow<Map<String, String>>(emptyMap())
    val tagColors: StateFlow<Map<String, String>> = _tagColors.asStateFlow()

    private val _vaultTagNames = MutableStateFlow<List<String>>(emptyList())
    val vaultTagNames: StateFlow<List<String>> = _vaultTagNames.asStateFlow()

    private var vaultTitles: Set<String> = emptySet()
    private var vaultPaths: Set<String> = emptySet()
    internal var hasLoaded = false
    internal var vaultNotesLoaded = false
    internal var vaultTagsLoaded = false
    private var openingJob: Job? = null
    private var openAwaitsRefresh = false

    init {
        if (initialNotes.isNotEmpty()) {
            applyVaultNotes(initialNotes)
            vaultNotesLoaded = true
        }
        if (initialTags.isNotEmpty()) {
            applyVaultTags(initialTags)
            vaultTagsLoaded = true
        }
    }

    val canFetchBody: Boolean
        get() = filler != null

    val preview: NoteBodyPreview?
        get() = (_phase.value as? NotePhase.Ready)?.detail?.body?.let(NoteBodyPreview::of)

    val title: String
        get() = (_phase.value as? NotePhase.Ready)?.detail?.summary?.title.orEmpty()

    val folderPath: String?
        get() = (_phase.value as? NotePhase.Ready)?.detail?.summary?.folderPath

    val exportText: String
        get() = (_phase.value as? NotePhase.Ready)?.detail?.body?.text.orEmpty()

    val hasCover: Boolean
        get() = _phase.value is NotePhase.Ready && NoteCoverValue.of(_metadata.value?.coverJson) != null

    val titleExists: ((String) -> Boolean)?
        get() {
            if (_vaultNotes.value.isEmpty()) return null
            val titles = vaultTitles
            val paths = vaultPaths
            return { target ->
                WikiTargets.names(target, titles = titles, paths = paths) ||
                    JournalLink.dateFromWikiTarget(target) != null
            }
        }

    fun showsPreview(preview: NoteBodyPreview): Boolean = when (preview) {
        is NoteBodyPreview.Text -> _blocksWalked.value
        NoteBodyPreview.NotPulled, NoteBodyPreview.Empty -> true
    }

    fun export(untitledLabel: String): NoteExport =
        NoteExport(title = title.ifEmpty { untitledLabel }, text = exportText)

    fun launchAction(block: suspend NotePageStore.() -> Unit): Job = scope.launch { block() }

    suspend fun open() {
        val job = startOrJoinOpen() ?: return
        try {
            job.join()
        } catch (cancelled: CancellationException) {
            job.cancel()
            throw cancelled
        }
    }

    suspend fun loadIfNeeded() {
        if (hasLoaded) return
        reload()
    }

    suspend fun reload(refreshVault: Boolean = false) {
        loadInternal(quietly = _phase.value is NotePhase.Ready, refreshVault = refreshVault)
    }

    suspend fun fetchBody() {
        val activeFiller = filler ?: return
        if (_fetch.value == BodyFetch.Fetching) return
        _fetch.value = BodyFetch.Fetching
        scope.async { pullBodyInternal(activeFiller) }.await()
    }

    suspend fun fetchFile() {
        fetchFileInternal()
    }

    suspend fun refreshFromRemote(): Boolean {
        val stale = hasLoaded && !openAwaitsRefresh
        val job = startOrJoinOpen()
        openAwaitsRefresh = false
        job?.join()
        if (!hasLoaded) return false

        val shownFileId = _file.value?.attachmentId
        return if (shownFileId != null) {
            refreshBinaryFileInternal(shownFileId, stale)
        } else {
            refreshTextNoteInternal(stale)
        }
    }

    suspend fun refreshAttachments() {
        val currentBlocks = _blocks.value
        if (currentBlocks.isNotEmpty()) {
            _attachments.value = readAttachments(currentBlocks)
        }
        if (_file.value != null) loadFileQuietly()
        _attachmentReloadGeneration.value += 1
    }

    suspend fun fetchWaitingAttachments(tryAgain: Boolean = false) {
        fetchWaitingAttachmentsInternal(tryAgain)
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun wikiDestination(target: String): WikiDestination? {
        val resolved =
            try {
                reader.resolveWikiTarget(target)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                val mapped = mapping().userFacing(error)
                storageLog.error("a wiki link could not be resolved", LogDetail.Code(mapped.code))
                return null
            }
        return if (resolved != null) {
            val journalDate = JournalLink.dateFromJournalId(resolved.id)
            if (journalDate != null) {
                WikiDestination.JournalDay(journalDate)
            } else {
                WikiDestination.Note(NoteRoute(id = resolved.id, heading = resolved.heading))
            }
        } else {
            JournalLink.dateFromWikiTarget(target)?.let { WikiDestination.JournalDay(it) }
        }
    }

    internal fun setPhase(value: NotePhase) {
        _phase.value = value
    }

    internal fun setFetch(value: BodyFetch) {
        _fetch.value = value
    }

    internal fun setFile(value: NoteFile?) {
        _file.value = value
    }

    internal fun setFileFetch(value: BodyFetch) {
        _fileFetch.value = value
    }

    internal fun setBlocks(value: List<Block>) {
        _blocks.value = value
    }

    internal fun setBlocksRead(value: Boolean) {
        _blocksRead.value = value
    }

    internal fun setBlocksWalked(value: Boolean) {
        _blocksWalked.value = value
    }

    internal fun setTables(value: Map<String, TableContent>) {
        _tables.value = value
    }

    internal fun setAttachments(value: Map<String, BlockAttachment>) {
        _attachments.value = value
    }

    internal fun setMetadata(value: NoteMetadata?) {
        _metadata.value = value
    }

    internal fun setComments(value: List<ReviewComment>) {
        _comments.value = value
    }

    internal fun setTaskCards(value: Map<String, TaskCard>) {
        _taskCards.value = value
    }

    internal fun setAttachmentFetchState(id: String, state: AttachmentFetchState?) {
        val next = LinkedHashMap(_attachmentFetches.value)
        if (state == null) next.remove(id) else next[id] = state
        _attachmentFetches.value = next
    }

    internal suspend fun shouldAskForAttachment(id: String, tryAgain: Boolean): Boolean {
        val existing = _attachmentFetches.value[id]
        val allowedByState =
            when (existing) {
                null -> true

                AttachmentFetchState.Downloading -> false

                is AttachmentFetchState.Failed ->
                    if (tryAgain) existing.error.recourse != UserFacingError.Recourse.BLOCKED else existing.asksOnSync
            }
        if (!allowedByState) return false
        var intact = false
        for (binding in _attachments.value.values) {
            if (binding is BlockAttachment.Bound && binding.attachment.attachmentId == id) {
                if (integrityCache.verifyAsync(binding.attachment, imagesDir) != null) {
                    intact = true
                    break
                }
            }
        }
        return !intact
    }

    @Suppress("TooGenericExceptionCaught")
    internal suspend fun loadFileQuietly() {
        try {
            _file.value = reader.file(route.id)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this note's file could not be read", LogDetail.Code(mapped.code))
        }
    }

    internal fun applyVaultNotes(notes: List<NoteSummary>) {
        _vaultNotes.value = notes
        vaultTitles = notes.mapTo(HashSet(notes.size)) { it.title.lowercase(Locale.ROOT) }
        vaultPaths = notes.mapTo(HashSet(notes.size)) { WikiTargets.pathKey(it) }
    }

    internal fun applyVaultTags(tags: List<TagSummary>) {
        val colors = HashMap<String, String>(tags.size)
        for (tag in tags) {
            val color = tag.color?.takeIf { it.isNotEmpty() } ?: continue
            colors[tag.name.lowercase(Locale.ROOT)] = color
        }
        _tagColors.value = colors
        _vaultTagNames.value = tags.map { it.name }
    }

    private suspend fun startOrJoinOpen(): Job? {
        var active: Job? = null
        while (active == null) {
            val current = openingJob ?: break
            if (!current.isCancelled) active = current else current.join()
        }
        return when {
            active != null -> active

            hasLoaded -> null

            else -> {
                openAwaitsRefresh = true
                scope.launch {
                    try {
                        loadInternal(quietly = false, refreshVault = false)
                    } finally {
                        openingJob = null
                    }
                }.also { openingJob = it }
            }
        }
    }
}

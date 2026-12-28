package com.memrynote.app.features.notes

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.text.NameOrder
import com.memrynote.app.design.AccentColor
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.app.features.notes.page.VaultLinkIndexStore
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagSummary
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

sealed interface BrowsePhase {
    data object Loading : BrowsePhase

    data class Ready(val outline: VaultOutline) : BrowsePhase

    data object Empty : BrowsePhase

    data class Unreadable(val error: UserFacingError) : BrowsePhase
}

@Suppress("LongParameterList", "TooManyFunctions")
class NotesBrowseStore(
    val reader: NotesReading,
    val writer: NotesWriting?,
    val filler: VaultFilling? = null,
    val canSetIcon: Boolean = writer != null,
    internal val requestSyncProvider: () -> Unit = {},
    internal val newNotesFolderProvider: () -> String? = { null },
    internal val mapping: () -> ErrorMapping,
    internal val telemetry: NotesTelemetry = NotesTelemetry(telemetry = null),
    val prefs: NotesBrowsePreferences = InMemoryNotesBrowsePreferences(),
    val scope: CoroutineScope,
    private val nameComparator: Comparator<String> = NameOrder.finder,
    internal val storageLog: Log = Log.storage,
    val linkIndexStore: VaultLinkIndexStore = VaultLinkIndexStore(scope = scope, storageLog = storageLog)
) {
    private val _phase = MutableStateFlow<BrowsePhase>(BrowsePhase.Loading)
    val phase: StateFlow<BrowsePhase> = _phase.asStateFlow()

    private val _bookmarks = MutableStateFlow<List<BookmarkEntry>>(emptyList())
    val bookmarks: StateFlow<List<BookmarkEntry>> = _bookmarks.asStateFlow()

    private val _tags = MutableStateFlow<List<TagSummary>>(emptyList())
    val tags: StateFlow<List<TagSummary>> = _tags.asStateFlow()

    private val _writeFailure = MutableStateFlow<UserFacingError?>(null)
    val writeFailure: StateFlow<UserFacingError?> = _writeFailure.asStateFlow()

    private val _detailsRevision = MutableStateFlow(0)
    val detailsRevision: StateFlow<Int> = _detailsRevision.asStateFlow()

    private val detailCache = NoteRowDetailCache()
    private var hasLoaded = false
    private var detailsLoadGeneration = 0

    val outline: VaultOutline?
        get() = (_phase.value as? BrowsePhase.Ready)?.outline

    val outlineFlow: StateFlow<VaultOutline?> by lazy {
        phase
            .map { (it as? BrowsePhase.Ready)?.outline }
            .stateIn(scope = scope, started = SharingStarted.Eagerly, initialValue = outline)
    }

    fun detail(
        noteId: String,
        dark: Boolean,
        accent: AccentColor.Palette,
        now: Instant = Instant.now(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()
    ): NoteRowDetail? {
        _detailsRevision.value
        return detailCache.detail(noteId, dark, accent, now, zoneId, locale)
    }

    fun launchAction(block: suspend NotesBrowseStore.() -> Unit): Job = scope.launch { block() }

    fun setRowStyle(style: NoteRowStyle) {
        prefs.setRowStyle(style)
        if (style == NoteRowStyle.DETAILED) {
            scope.launch { loadDetails() }
        }
    }

    fun dismissWriteFailure() {
        _writeFailure.value = null
    }

    internal fun setWriteFailure(error: UserFacingError) {
        _writeFailure.value = error
    }

    suspend fun loadIfNeeded() {
        if (hasLoaded) return
        load()
    }

    suspend fun refreshOrLoad() {
        if (!hasLoaded) {
            load()
        } else {
            refresh()
        }
    }

    suspend fun reload() {
        load()
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun refresh() {
        when (_phase.value) {
            is BrowsePhase.Ready, BrowsePhase.Empty -> Unit
            BrowsePhase.Loading, is BrowsePhase.Unreadable -> return
        }
        val linkRevision = linkIndexStore.currentRevision()
        val folders: List<FolderSummary>
        val notes: List<NoteSummary>
        try {
            folders = reader.folders()
            notes = reader.list()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            return
        }
        val nextPhase =
            if (folders.isEmpty() && notes.isEmpty()) {
                BrowsePhase.Empty
            } else {
                BrowsePhase.Ready(VaultOutline.build(folders, notes, nameComparator))
            }
        if (_phase.value != nextPhase) {
            _phase.value = nextPhase
        }
        if (loadShortcuts()) {
            linkIndexStore.publish(notes = notes, tags = _tags.value, expectedRevision = linkRevision)
        }
        if (prefs.rowStyle.value == NoteRowStyle.DETAILED) {
            loadDetails()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadDetails() {
        detailsLoadGeneration += 1
        val generation = detailsLoadGeneration
        try {
            val rows = reader.listDetails()
            if (generation != detailsLoadGeneration) return
            if (detailCache.replace(rows)) {
                _detailsRevision.value += 1
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this vault's note previews could not be read", LogDetail.Code(mapped.code))
        }
    }

    fun notifyVaultChanged() {
        linkIndexStore.invalidate()
        scope.launch {
            refresh()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun load() {
        hasLoaded = true
        _phase.value = BrowsePhase.Loading
        val linkRevision = linkIndexStore.currentRevision()
        val folders: List<FolderSummary>
        val notes: List<NoteSummary>
        try {
            folders = reader.folders()
            notes = reader.list()
        } catch (cancelled: CancellationException) {
            hasLoaded = false
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("this vault's folders and notes could not be read", LogDetail.Code(mapped.code))
            hasLoaded = false
            _phase.value = BrowsePhase.Unreadable(mapped)
            return
        }
        storageLog.info("read a vault outline", LogDetail.Count(notes.size))
        if (folders.isEmpty() && notes.isEmpty()) {
            _phase.value = BrowsePhase.Empty
            _bookmarks.value = emptyList()
            _tags.value = emptyList()
            linkIndexStore.publish(notes = emptyList(), tags = emptyList(), expectedRevision = linkRevision)
            return
        }
        _phase.value = BrowsePhase.Ready(VaultOutline.build(folders, notes, nameComparator))
        if (loadShortcuts()) {
            linkIndexStore.publish(notes = notes, tags = _tags.value, expectedRevision = linkRevision)
        }
        if (prefs.rowStyle.value == NoteRowStyle.DETAILED) {
            loadDetails()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun loadShortcuts(): Boolean = try {
        _bookmarks.value = reader.bookmarks()
        _tags.value = reader.tags()
        true
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("this vault's bookmarks or tags could not be read", LogDetail.Code(mapped.code))
        false
    }
}

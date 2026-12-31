package com.memrynote.app.features.notes.links

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.page.JournalLink
import com.memrynote.app.features.notes.page.WikiDestination
import com.memrynote.app.features.search.VaultSearching
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.BacklinkRow
import com.memrynote.core.LinkedTask
import com.memrynote.core.UnlinkedMention
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext

data class BacklinkEntry(val id: String, val title: String, val destination: WikiDestination) {
    companion object {
        fun of(row: BacklinkRow): BacklinkEntry {
            val day = if (row.sourceKind == "journal") {
                row.sourceDate?.let(JournalLink::dateFromWikiTarget)
                    ?: JournalLink.dateFromWikiTarget(row.sourceTitle)
                    ?: JournalLink.dateFromJournalId(row.sourceId)
            } else {
                null
            }
            return if (day != null) {
                BacklinkEntry(row.sourceId, day, WikiDestination.JournalDay(day))
            } else {
                val title = if (row.viaProperty) "${row.targetTitle} → ${row.sourceTitle}" else row.sourceTitle
                BacklinkEntry(row.sourceId, title, WikiDestination.Note(NoteRoute(row.sourceId)))
            }
        }
    }
}

data class Backlinks(
    val rows: List<BacklinkEntry>? = null,
    val order: BacklinkOrder = BacklinkOrder.RECENT,
    val failure: UserFacingError? = null,
    val showingSheet: Boolean = false
)

data class MentionRow(val source: UnlinkedMention, val spots: List<UnlinkedMentionLocator.Spot?>)

data class Mentions(
    val rows: List<MentionRow> = emptyList(),
    val expanded: Boolean = false,
    val pending: Boolean = false,
    val changed: Boolean = false,
    val failure: UserFacingError? = null,
    val readFailure: UserFacingError? = null
)

class NoteConnectionsStore(
    private val noteId: String,
    private val reader: NotesReading,
    private val mapping: () -> ErrorMapping,
    private val log: Log = Log.storage,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default
) {
    private val _backlinks = MutableStateFlow(Backlinks())
    val backlinks = _backlinks.asStateFlow()
    private val _mentions = MutableStateFlow(Mentions())
    val mentions = _mentions.asStateFlow()
    private val _tasks = MutableStateFlow<List<LinkedTask>>(emptyList())
    val tasks = _tasks.asStateFlow()

    fun showSheet(show: Boolean) {
        _backlinks.update { it.copy(showingSheet = show) }
    }

    fun orderBy(order: BacklinkOrder) {
        _backlinks.update { it.copy(order = order) }
    }

    fun toggle() {
        _mentions.update { it.copy(expanded = !it.expanded, changed = false, failure = null) }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadBacklinks(search: VaultSearching?) {
        val order = backlinks.value.order
        try {
            val rows = search?.linksTo(noteId, order).orEmpty().map(BacklinkEntry::of)
            currentCoroutineContext().ensureActive()
            _backlinks.update { it.copy(rows = rows, failure = null) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val mapped = mapping().userFacing(error)
            log.error("the backlinks could not be read", LogDetail.Code(mapped.code))
            _backlinks.update { it.copy(failure = mapped) }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadTasks() {
        try {
            val loaded = reader.linkedTasks(noteId)
            currentCoroutineContext().ensureActive()
            _tasks.value = loaded
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            log.error("this note's linked tasks could not be read", LogDetail.Code(mapping().userFacing(error).code))
            _tasks.value = emptyList()
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadMentions(search: VaultSearching?, canLink: Boolean) {
        val locate = canLink && mentions.value.expanded
        try {
            val rows = search?.unlinkedMentions(noteId).orEmpty().map { source ->
                val spots = if (locate && source.sourceKind == "note") {
                    val blocks = reader.blocks(source.sourceId).orEmpty()
                    withContext(dispatcher) { UnlinkedMentionLocator.locate(source, blocks) }
                } else {
                    emptyList()
                }
                MentionRow(source, spots)
            }
            currentCoroutineContext().ensureActive()
            _mentions.update { it.copy(rows = rows, readFailure = null) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val mapped = mapping().userFacing(error)
            log.error("the unlinked mentions could not be read", LogDetail.Code(mapped.code))
            _mentions.update { it.copy(readFailure = mapped) }
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun link(row: MentionRow, index: Int, title: String, linker: MentionLinker): Boolean {
        val state = mentions.value
        val eligible = row.source.sourceKind == "note" && index in row.source.mentions.indices
        if (!state.expanded || state.pending || !eligible) return false
        _mentions.value = state.copy(pending = true, changed = false, failure = null)
        return try {
            val spot = row.spots.getOrNull(index)
            val landed = spot != null && row in state.rows &&
                linker.link(MentionChoice(row.source, index, noteId, title, spot))
            _mentions.update {
                if (landed) {
                    it.copy(rows = it.rows.filterNot { item -> item.source.sourceId == row.source.sourceId })
                } else {
                    it.copy(changed = true)
                }
            }
            landed
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val mapped = mapping().userFacing(error)
            log.error("an unlinked mention could not be linked", LogDetail.Code(mapped.code))
            _mentions.update { it.copy(failure = mapped) }
            false
        } finally {
            _mentions.update { it.copy(pending = false) }
        }
    }
}

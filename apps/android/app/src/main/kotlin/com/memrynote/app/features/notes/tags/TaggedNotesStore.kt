package com.memrynote.app.features.notes.tags

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NotesBrowseStore
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.TagAdmin
import com.memrynote.app.features.notes.TagAdminResult
import com.memrynote.app.features.notes.createNote
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface TaggedNotesPhase {
    data object Loading : TaggedNotesPhase

    data class Ready(val notes: List<NoteSummary>) : TaggedNotesPhase

    data class Failed(val error: UserFacingError) : TaggedNotesPhase
}

@Suppress("LongParameterList", "TooManyFunctions")
class TaggedNotesStore(
    initialTag: String,
    private val reader: NotesReading,
    private val browse: NotesBrowseStore,
    val tagAdmin: TagAdmin?,
    private val mapping: () -> ErrorMapping,
    val scope: CoroutineScope,
    private val storageLog: Log = Log.storage
) {
    private val _tag = MutableStateFlow(initialTag)
    val tag: StateFlow<String> = _tag.asStateFlow()

    private val _phase = MutableStateFlow<TaggedNotesPhase>(TaggedNotesPhase.Loading)
    val phase: StateFlow<TaggedNotesPhase> = _phase.asStateFlow()

    private val _allTags = MutableStateFlow<List<TagItem>>(emptyList())
    val allTags: StateFlow<List<TagItem>> = _allTags.asStateFlow()

    private val _failure = MutableStateFlow<UserFacingError?>(null)
    val failure: StateFlow<UserFacingError?> = _failure.asStateFlow()

    private var hasLoaded = false

    val canCreate: Boolean
        get() = browse.writer != null && browse.canSetIcon

    fun currentItem(): TagItem? {
        val current = _tag.value
        return _allTags.value.firstOrNull { it.name.equals(current, ignoreCase = true) }
    }

    fun itemCount(): Int = currentItem()?.let { (it.notes + it.journals + it.tasks).toInt() } ?: 0

    fun dismissFailure() {
        _failure.value = null
    }

    fun launchAction(block: suspend TaggedNotesStore.() -> Unit): Job = scope.launch { block() }

    suspend fun loadIfNeeded() {
        if (hasLoaded) return
        hasLoaded = true
        load()
        loadAllTags()
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun refresh() {
        if (_phase.value !is TaggedNotesPhase.Ready) return
        try {
            val notes = reader.notesTagged(_tag.value)
            _phase.value = TaggedNotesPhase.Ready(notes)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            // Quiet refresh keeps the existing list.
        }
    }

    suspend fun loadAllTags() {
        val admin = tagAdmin ?: return
        when (val result = admin.tagList()) {
            is TagAdminResult.Success -> _allTags.value = result.value
            is TagAdminResult.Failure -> Unit
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun createNoteWithTag(onOpenNote: (String) -> Unit) {
        val activeWriter = browse.writer?.takeIf { browse.canSetIcon } ?: return
        val id = browse.createNote(folderPath = null) ?: return
        try {
            activeWriter.setTags(id = id, tags = listOf(_tag.value))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            _failure.value = mapping().userFacing(error)
        }
        browse.requestSyncProvider()
        afterWrite()
        onOpenNote(id)
    }

    suspend fun renameTag(newName: String, onRenamed: (String) -> Unit) {
        val admin = tagAdmin ?: return
        val old = _tag.value
        val trimmed = newName.trim()
        if (trimmed.isEmpty() || trimmed == old) return
        when (val result = admin.renameTag(old = old, new = trimmed)) {
            is TagAdminResult.Success -> {
                _tag.value = trimmed
                onRenamed(trimmed)
                afterWrite()
            }

            is TagAdminResult.Failure -> _failure.value = result.error
        }
    }

    suspend fun styleTag(item: TagItem, color: String?, icon: String?) {
        val admin = tagAdmin ?: return
        if (color != null && color != item.color) {
            when (val result = admin.setTagColor(tag = item.name, color = color)) {
                is TagAdminResult.Success -> Unit
                is TagAdminResult.Failure -> _failure.value = result.error
            }
        }
        if (icon != item.icon) {
            when (val result = admin.setTagIcon(tag = item.name, icon = icon)) {
                is TagAdminResult.Success -> Unit
                is TagAdminResult.Failure -> _failure.value = result.error
            }
        }
        afterWrite()
    }

    suspend fun mergeTag(source: String, target: String, onMerged: (String) -> Unit) {
        val admin = tagAdmin ?: return
        when (val result = admin.mergeTag(source = source, target = target)) {
            is TagAdminResult.Success -> {
                _tag.value = target
                onMerged(target)
                afterWrite()
            }

            is TagAdminResult.Failure -> _failure.value = result.error
        }
    }

    suspend fun deleteTag(onDeleted: () -> Unit) {
        val admin = tagAdmin ?: return
        when (val result = admin.deleteTag(_tag.value)) {
            is TagAdminResult.Success -> {
                browse.refresh()
                onDeleted()
            }

            is TagAdminResult.Failure -> _failure.value = result.error
        }
    }

    private suspend fun afterWrite() {
        refresh()
        browse.refresh()
        loadAllTags()
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun load() {
        try {
            _phase.value = TaggedNotesPhase.Ready(reader.notesTagged(_tag.value))
        } catch (cancelled: CancellationException) {
            hasLoaded = false
            throw cancelled
        } catch (error: Throwable) {
            storageLog.error("a tag's notes could not be read")
            _phase.value = TaggedNotesPhase.Failed(mapping().userFacing(error))
        }
    }
}

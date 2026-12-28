package com.memrynote.app.features.notes.page

import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NotesTelemetry
import com.memrynote.app.features.notes.NotesWriting
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface NoteActionStatus {
    data object Idle : NoteActionStatus

    data object Working : NoteActionStatus

    data class Failed(val error: UserFacingError) : NoteActionStatus
}

@Suppress("LongParameterList", "TooManyFunctions")
class NotePageActions(
    val noteId: String,
    private val writer: NotesWriting?,
    private val requestSync: () -> Unit = {},
    private val onVaultChanged: () -> Unit = {},
    private val mapping: () -> ErrorMapping,
    private val telemetry: NotesTelemetry = NotesTelemetry(telemetry = null),
    val scope: CoroutineScope,
    private val storageLog: Log = Log.storage
) {
    private val _status = MutableStateFlow<NoteActionStatus>(NoteActionStatus.Idle)
    val status: StateFlow<NoteActionStatus> = _status.asStateFlow()

    private val _isFavorite = MutableStateFlow(false)
    val isFavorite: StateFlow<Boolean> = _isFavorite.asStateFlow()

    private val _fullWidth = MutableStateFlow<Boolean?>(null)
    val fullWidth: StateFlow<Boolean?> = _fullWidth.asStateFlow()

    private val _deleted = MutableStateFlow(false)
    val deleted: StateFlow<Boolean> = _deleted.asStateFlow()

    val canWrite: Boolean
        get() = writer != null

    val failure: UserFacingError?
        get() = (_status.value as? NoteActionStatus.Failed)?.error

    fun launch(block: suspend NotePageActions.() -> Unit): Job = scope.launch { block() }

    suspend fun rename(title: String): Boolean {
        val active = writer ?: return false
        return runWrite {
            active.rename(id = noteId, title = title)
        }
    }

    suspend fun move(folderPath: String?): Boolean {
        val active = writer ?: return false
        return runWrite {
            active.move(id = noteId, folderPath = folderPath)
        }
    }

    suspend fun delete(): Boolean {
        val active = writer ?: return false
        val ok = runWrite { active.delete(id = noteId) }
        if (ok) {
            _deleted.value = true
            telemetry.noteDeleted()
        }
        return ok
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadFavorite() {
        val active = writer ?: return
        _isFavorite.value =
            try {
                active.isBookmarked(itemType = "note", itemId = noteId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                false
            }
    }

    suspend fun toggleFavorite(): Boolean {
        val active = writer ?: return false
        return runWrite {
            _isFavorite.value = active.toggleBookmark(itemType = "note", itemId = noteId)
        }
    }

    @Suppress("TooGenericExceptionCaught")
    suspend fun loadFullWidth() {
        val active = writer ?: return
        try {
            _fullWidth.value = active.fullWidth(noteId)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            storageLog.error("a note's width did not read")
        }
    }

    suspend fun toggleFullWidth(currentlyFull: Boolean): Boolean {
        val active = writer ?: return false
        val next = !currentlyFull
        return runWrite {
            active.setFullWidth(id = noteId, fullWidth = next)
            _fullWidth.value = next
        }
    }

    suspend fun setIcon(icon: String?, iconColor: String? = null): Boolean {
        val active = writer ?: return false
        return runWrite {
            active.setIcon(id = noteId, icon = icon, iconColor = iconColor)
        }
    }

    suspend fun duplicate(title: String): String? {
        val active = writer ?: return null
        var copyId: String? = null
        val ok = runWrite {
            copyId = active.duplicate(id = noteId, title = title)
        }
        return if (ok) copyId else null
    }

    fun dismissFailure() {
        _status.value = NoteActionStatus.Idle
    }

    @Suppress("TooGenericExceptionCaught")
    private suspend fun runWrite(work: suspend () -> Unit): Boolean {
        _status.value = NoteActionStatus.Working
        return try {
            work()
            _status.value = NoteActionStatus.Idle
            requestSync()
            onVaultChanged()
            true
        } catch (cancelled: CancellationException) {
            _status.value = NoteActionStatus.Idle
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            storageLog.error("a note page action did not land", LogDetail.Code(mapped.code))
            _status.value = NoteActionStatus.Failed(mapped)
            false
        }
    }
}

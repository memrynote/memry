package com.memrynote.app.features.notes.page

import com.memrynote.app.core.LogDetail
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.features.sync.AttachmentFetchState
import com.memrynote.app.features.sync.VaultFilling
import com.memrynote.app.features.sync.openedPath
import com.memrynote.app.seams.PathReachability
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.Reachable
import com.memrynote.core.ReviewComment
import com.memrynote.core.TableContent
import com.memrynote.core.TaskCard
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

sealed interface NotePhase {
    data object Loading : NotePhase

    data class Ready(val detail: NoteDetail) : NotePhase

    data object Missing : NotePhase

    data class Unreadable(val error: UserFacingError) : NotePhase
}

sealed interface BodyFetch {
    data object Idle : BodyFetch

    data object Fetching : BodyFetch

    data object Incomplete : BodyFetch

    data class Failed(val error: UserFacingError) : BodyFetch
}

sealed interface NoteBodyPreview {
    data class Text(val text: String) : NoteBodyPreview

    data object NotPulled : NoteBodyPreview

    data object Empty : NoteBodyPreview

    companion object {
        fun of(body: NoteBody): NoteBodyPreview = when {
            body.text.isNotEmpty() -> Text(body.text)
            body.present -> Empty
            else -> NotPulled
        }
    }
}

sealed interface WikiDestination {
    data class Note(val route: NoteRoute) : WikiDestination

    data class JournalDay(val date: String) : WikiDestination
}

object NotePageReads {
    private val ATTACHMENT_BLOCK_KINDS = setOf("image", "inlineImage", "file", "audio", "video")

    fun attachmentUrls(blocks: List<Block>): List<String> {
        val seen = LinkedHashSet<String>()
        for (block in blocks) {
            if (block.kind in ATTACHMENT_BLOCK_KINDS) {
                val url = block.props.firstOrNull { it.name == "url" }?.value
                if (!url.isNullOrEmpty()) seen.add(url)
            }
            for (run in block.inline) {
                if ("inlineImage" in run.marks) {
                    val src = run.markAttrs["inlineImage.src"] ?: run.target
                    if (!src.isNullOrEmpty()) seen.add(src)
                }
            }
        }
        return seen.toList()
    }

    @Suppress("TooGenericExceptionCaught")
    internal suspend fun tables(
        reader: NotesReading,
        noteId: String,
        currentBlocks: List<Block>,
        onError: (Throwable) -> Unit
    ): Map<String, TableContent> {
        val loaded = LinkedHashMap<String, TableContent>()
        for (block in currentBlocks) {
            val blockId = if (block.kind == "table") block.id else null
            if (blockId != null) {
                try {
                    reader.table(id = noteId, blockId = blockId)?.let { loaded[blockId] = it }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Throwable) {
                    onError(error)
                }
            }
        }
        return loaded
    }

    @Suppress("TooGenericExceptionCaught")
    internal suspend fun attachments(
        reader: NotesReading,
        noteId: String,
        currentBlocks: List<Block>,
        onError: (Throwable) -> Unit
    ): Map<String, BlockAttachment> {
        val bound = LinkedHashMap<String, BlockAttachment>()
        for (url in attachmentUrls(currentBlocks)) {
            try {
                bound[url] = reader.attachmentForBlock(id = noteId, url = url)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                onError(error)
            }
        }
        return bound
    }
}

internal suspend fun NotePageStore.readTables(currentBlocks: List<Block>): Map<String, TableContent> =
    NotePageReads.tables(reader, route.id, currentBlocks) { error ->
        val mapped = mapping().userFacing(error)
        storageLog.error("a table in this note could not be read", LogDetail.Code(mapped.code))
    }

internal suspend fun NotePageStore.readAttachments(currentBlocks: List<Block>): Map<String, BlockAttachment> =
    NotePageReads.attachments(reader, route.id, currentBlocks) { error ->
        val mapped = mapping().userFacing(error)
        storageLog.error("an attachment could not be resolved", LogDetail.Code(mapped.code))
    }

@Suppress("TooGenericExceptionCaught")
internal suspend fun NotePageStore.readComments(): List<ReviewComment> = try {
    reader.comments(id = route.id)
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Throwable) {
    val mapped = mapping().userFacing(error)
    storageLog.error("this note's review comments could not be read", LogDetail.Code(mapped.code))
    emptyList()
}

@Suppress("TooGenericExceptionCaught")
internal suspend fun NotePageStore.readTaskCards(currentBlocks: List<Block>): Map<String, TaskCard> {
    val cards = LinkedHashMap<String, TaskCard>()
    for (block in currentBlocks) {
        val taskId =
            if (block.kind == "taskBlock") {
                block.props.firstOrNull { it.name == "taskId" }?.value?.takeIf { it.isNotEmpty() }
            } else {
                null
            }
        if (taskId != null) {
            try {
                reader.task(id = taskId)?.let { cards[taskId] = it }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                // Task block renders from its own props when the task card is absent.
            }
        }
    }
    return cards
}

internal suspend fun NotePageStore.fetchWaitingAttachmentsInternal(tryAgain: Boolean) {
    val activeFiller = filler ?: return
    val observed = reachability?.invoke() ?: PathReachability.UNKNOWN_PATH
    val reachable = AttachmentDownload.openedPath(observed)
    if (reachable == Reachable.OFFLINE) return

    if (attachments.value.values.any { it is BlockAttachment.Unknown }) {
        nameUnboundAttachments(activeFiller)
    }

    val waiting = collectWaitingAttachmentIds()
    val landed = ArrayList<String>()
    try {
        for (id in waiting) {
            if (!coroutineContext.isActive) break
            if (shouldAskForAttachment(id, tryAgain) && fetchOneAttachment(activeFiller, id, reachable)) {
                landed.add(id)
            }
        }
    } finally {
        if (landed.isNotEmpty()) {
            val rebind =
                scope.launch {
                    try {
                        activeFiller.signals.emitAttachmentLanded()
                        refreshAttachments()
                    } finally {
                        for (id in landed) {
                            setAttachmentFetchState(id, null)
                        }
                    }
                }
            if (coroutineContext.isActive) {
                rebind.join()
            }
        }
    }
}

private suspend fun NotePageStore.collectWaitingAttachmentIds(): Set<String> {
    val waiting = LinkedHashSet<String>()
    for (binding in attachments.value.values) {
        if (binding is BlockAttachment.Bound && integrityCache.verifyAsync(binding.attachment, imagesDir) == null) {
            waiting.add(binding.attachment.attachmentId)
        }
    }
    return waiting
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.fetchOneAttachment(
    activeFiller: VaultFilling,
    id: String,
    reachable: Reachable
): Boolean {
    setAttachmentFetchState(id, AttachmentFetchState.Downloading)
    return try {
        val summary = activeFiller.fetchAttachment(attachmentId = id, reachable = reachable)
        if (!summary.downloaded) setAttachmentFetchState(id, null)
        summary.downloaded
    } catch (cancelled: CancellationException) {
        setAttachmentFetchState(id, null)
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        syncLog.error("an attachment could not be fetched", LogDetail.Code(mapped.code))
        setAttachmentFetchState(id, AttachmentFetchState.Failed(mapped))
        false
    }
}

@Suppress("TooGenericExceptionCaught")
private suspend fun NotePageStore.nameUnboundAttachments(activeFiller: VaultFilling) {
    try {
        if (activeFiller.fetchNoteManifests(route.id) > 0u) {
            refreshAttachments()
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        syncLog.error("a note's attachments could not be named", LogDetail.Code(mapped.code))
    }
}

@Suppress("TooGenericExceptionCaught")
internal suspend fun NotePageStore.fetchFileInternal() {
    val activeFiller = filler
    val currentFile = file.value
    val observed = reachability?.invoke() ?: PathReachability.UNKNOWN_PATH
    val canFetch =
        activeFiller != null &&
            currentFile != null &&
            fileFetch.value != BodyFetch.Fetching &&
            AttachmentDownload.openedPath(observed) != Reachable.OFFLINE
    val alreadyIntact =
        currentFile?.attachment?.let { integrityCache.verifyAsync(it, imagesDir) != null } == true
    if (!canFetch || alreadyIntact) return

    setFileFetch(BodyFetch.Fetching)
    scope.async {
        try {
            activeFiller.fetchAttachment(attachmentId = currentFile.attachmentId, reachable = Reachable.WIFI)
            activeFiller.signals.emitAttachmentLanded()
            setFileFetch(BodyFetch.Idle)
        } catch (cancelled: CancellationException) {
            setFileFetch(BodyFetch.Idle)
            throw cancelled
        } catch (error: Throwable) {
            val mapped = mapping().userFacing(error)
            syncLog.error("a note's file could not be fetched", LogDetail.Code(mapped.code))
            setFileFetch(BodyFetch.Failed(mapped))
        }
        loadFileQuietly()
    }.await()
}

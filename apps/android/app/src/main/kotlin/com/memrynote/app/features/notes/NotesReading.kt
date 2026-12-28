package com.memrynote.app.features.notes

import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.Block
import com.memrynote.core.BlockAttachment
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.CachedAttachment
import com.memrynote.core.FolderSummary
import com.memrynote.core.LinkedTask
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteFile
import com.memrynote.core.NoteLinkTarget
import com.memrynote.core.NoteListDetail
import com.memrynote.core.NoteMetadata
import com.memrynote.core.NoteReadBundle
import com.memrynote.core.NoteSummary
import com.memrynote.core.PortalSlice
import com.memrynote.core.PortalStatus
import com.memrynote.core.ReminderSummary
import com.memrynote.core.ReviewComment
import com.memrynote.core.TableContent
import com.memrynote.core.TagSummary
import com.memrynote.core.TaskCard
import com.memrynote.core.TemplateSummary
import com.memrynote.core.Vault
import com.memrynote.core.WikiLinkCandidates

sealed interface NoteBundleRead {
    data object Unsupported : NoteBundleRead

    data object Missing : NoteBundleRead

    data class Loaded(val bundle: NoteReadBundle) : NoteBundleRead
}

@Suppress("TooManyFunctions")
interface NotesReading {
    suspend fun folders(): List<FolderSummary>

    suspend fun list(): List<NoteSummary>

    suspend fun read(id: String): NoteDetail?

    suspend fun metadata(id: String): NoteMetadata? = null

    suspend fun resolveWikiTarget(target: String): NoteLinkTarget? = null

    suspend fun blocks(id: String): List<Block>? = null

    suspend fun table(id: String, blockId: String): TableContent? = null

    suspend fun attachments(id: String): List<CachedAttachment> = emptyList()

    suspend fun linkedTasks(noteId: String): List<LinkedTask> = emptyList()

    suspend fun comments(id: String): List<ReviewComment> = emptyList()

    suspend fun task(id: String): TaskCard? = null

    suspend fun templates(): List<TemplateSummary> = emptyList()

    suspend fun reminders(noteId: String): List<ReminderSummary> = emptyList()

    suspend fun tags(): List<TagSummary> = emptyList()

    suspend fun notesTagged(tag: String): List<NoteSummary> = emptyList()

    suspend fun journalsTagged(tag: String): List<NoteSummary> = emptyList()

    suspend fun attachmentForBlock(id: String, url: String): BlockAttachment = BlockAttachment.Unknown

    suspend fun file(id: String): NoteFile? = null

    suspend fun bookmarks(): List<BookmarkEntry> = emptyList()

    suspend fun listDetails(): List<NoteListDetail> = emptyList()

    suspend fun portalSlice(id: String, definitionJson: String): PortalSlice =
        PortalSlice(status = PortalStatus.MISSING_NOTE, blocks = emptyList())

    suspend fun openBundle(id: String): NoteBundleRead = NoteBundleRead.Unsupported

    suspend fun wikiLinkCandidates(query: String, limit: UInt): WikiLinkCandidates? = null
}

@Suppress("TooManyFunctions")
class CoreNotesReader(private val vault: Vault, private val executor: CoreExecutor) : NotesReading {
    override suspend fun folders(): List<FolderSummary> = executor.run { vault.notes().folders() }

    override suspend fun list(): List<NoteSummary> = executor.run { vault.notes().list() }

    override suspend fun read(id: String): NoteDetail? = executor.run { vault.notes().read(id) }

    override suspend fun metadata(id: String): NoteMetadata? = executor.run { vault.notes().metadata(id) }

    override suspend fun resolveWikiTarget(target: String): NoteLinkTarget? =
        executor.run { vault.notes().resolveWikiTarget(target) }

    override suspend fun blocks(id: String): List<Block>? = executor.run { vault.notes().blocks(id) }

    override suspend fun table(id: String, blockId: String): TableContent? =
        executor.run { vault.notes().table(id, blockId) }

    override suspend fun attachments(id: String): List<CachedAttachment> =
        executor.run { vault.notes().attachments(id) }

    override suspend fun linkedTasks(noteId: String): List<LinkedTask> =
        executor.run { vault.notes().linkedTasks(noteId) }

    override suspend fun comments(id: String): List<ReviewComment> = executor.run { vault.notes().comments(id) }

    override suspend fun task(id: String): TaskCard? = executor.run { vault.notes().task(id) }

    override suspend fun templates(): List<TemplateSummary> = executor.run { vault.notes().templates() }

    override suspend fun reminders(noteId: String): List<ReminderSummary> =
        executor.run { vault.notes().reminders(noteId) }

    override suspend fun tags(): List<TagSummary> = executor.run { vault.notes().tags() }

    override suspend fun notesTagged(tag: String): List<NoteSummary> = executor.run { vault.notes().notesTagged(tag) }

    override suspend fun journalsTagged(tag: String): List<NoteSummary> =
        executor.run { vault.notes().journalsTagged(tag) }

    override suspend fun attachmentForBlock(id: String, url: String): BlockAttachment =
        executor.run { vault.notes().attachmentForBlock(id, url) }

    override suspend fun file(id: String): NoteFile? = executor.run { vault.notes().file(id) }

    override suspend fun bookmarks(): List<BookmarkEntry> = executor.run { vault.notes().bookmarks() }

    override suspend fun listDetails(): List<NoteListDetail> = executor.run { vault.notes().listDetails() }

    override suspend fun portalSlice(id: String, definitionJson: String): PortalSlice =
        executor.run { vault.notes().portalSlice(id, definitionJson) }

    override suspend fun openBundle(id: String): NoteBundleRead = executor.run {
        val bundle = vault.notes().openBundle(id)
        if (bundle != null) NoteBundleRead.Loaded(bundle) else NoteBundleRead.Missing
    }

    override suspend fun wikiLinkCandidates(query: String, limit: UInt): WikiLinkCandidates =
        executor.run { vault.notes().wikiLinkCandidates(query, limit) }
}

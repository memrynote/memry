package com.memrynote.app.features.notes

import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.core.BookmarkEntry
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteListDetail
import com.memrynote.core.NoteSummary
import com.memrynote.core.TagItem
import com.memrynote.core.TagSummary

internal fun notesTestErrorMapping(log: Log = Log.capturing { _, _ -> }): ErrorMapping = ErrorMapping(
    strings =
        ErrorStrings { id, args ->
            if (args.isEmpty()) "res:$id" else "res:$id(${args.joinToString(",")})"
        },
    log = log
)

internal fun sampleFolder(
    path: String,
    name: String = path.substringAfterLast('/'),
    parent: String? = path.substringBeforeLast('/', "").ifEmpty { null },
    icon: String? = null,
    iconColor: String? = null
): FolderSummary = FolderSummary(
    path = path,
    parentPath = parent,
    name = name,
    icon = icon,
    iconColor = iconColor
)

internal fun sampleNote(
    id: String,
    title: String = id,
    folderPath: String? = null,
    emoji: String? = null,
    iconColor: String? = null,
    createdAt: Long? = 1_000L,
    modifiedAt: Long? = 2_000L
): NoteSummary = NoteSummary(
    id = id,
    title = title,
    folderPath = folderPath,
    emoji = emoji,
    iconColor = iconColor,
    createdAt = createdAt,
    modifiedAt = modifiedAt,
    aliases = emptyList()
)

internal class FakeNotesReader(
    var folders: List<FolderSummary> = emptyList(),
    var notes: List<NoteSummary> = emptyList(),
    var bookmarks: List<BookmarkEntry> = emptyList(),
    var tags: List<TagSummary> = emptyList(),
    var details: List<NoteListDetail> = emptyList(),
    var bodies: MutableMap<String, NoteBody> = HashMap(),
    var notesByTag: MutableMap<String, List<NoteSummary>> = HashMap(),
    var throwOnList: Throwable? = null,
    var throwOnDetails: Throwable? = null,
    var throwOnTagged: Throwable? = null
) : NotesReading {
    var listCalls = 0
    var detailCalls = 0

    override suspend fun folders(): List<FolderSummary> {
        throwOnList?.let { throw it }
        return folders
    }

    override suspend fun list(): List<NoteSummary> {
        listCalls += 1
        throwOnList?.let { throw it }
        return notes
    }

    override suspend fun read(id: String): NoteDetail? {
        val summary = notes.firstOrNull { it.id == id } ?: return null
        val body = bodies[id] ?: NoteBody(text = "Body of $id", present = true)
        return NoteDetail(summary = summary, body = body)
    }

    override suspend fun tags(): List<TagSummary> = tags

    override suspend fun bookmarks(): List<BookmarkEntry> = bookmarks

    override suspend fun listDetails(): List<NoteListDetail> {
        detailCalls += 1
        throwOnDetails?.let { throw it }
        return details
    }

    override suspend fun notesTagged(tag: String): List<NoteSummary> {
        throwOnTagged?.let { throw it }
        return notesByTag[tag].orEmpty()
    }
}

@Suppress("TooManyFunctions")
internal class FakeNotesWriter(
    var nextCreatedId: String = "created-1",
    var failOnDeleteIds: Set<String> = emptySet(),
    var failOnCreate: Throwable? = null,
    var failOnSetTags: Throwable? = null
) : NotesWriting {
    val calls = ArrayList<String>()
    val createdFolders = ArrayList<String>()
    val deletedNotes = ArrayList<String>()
    val deletedFolders = ArrayList<String>()
    var lastCreateFolder: String? = "UNSET"
    var lastIconSet: Triple<String, String?, String?>? = null
    var lastFolderIconSet: Triple<String, String?, String?>? = null
    var lastTagsSet: Pair<String, List<String>>? = null

    override suspend fun create(title: String, folderPath: String?): String {
        calls.add("create:$title:$folderPath")
        failOnCreate?.let { throw it }
        lastCreateFolder = folderPath
        return nextCreatedId
    }

    override suspend fun rename(id: String, title: String) {
        calls.add("rename:$id:$title")
    }

    override suspend fun move(id: String, folderPath: String?) {
        calls.add("move:$id:$folderPath")
    }

    override suspend fun delete(id: String) {
        calls.add("delete:$id")
        if (id in failOnDeleteIds) throw IllegalStateException("delete failed")
        deletedNotes.add(id)
    }

    override suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?): String {
        calls.add("createFromTemplate:$templateId:$title:$folderPath")
        lastCreateFolder = folderPath
        return nextCreatedId
    }

    override suspend fun createFolder(path: String) {
        calls.add("createFolder:$path")
        createdFolders.add(path)
    }

    override suspend fun setFolderIcon(path: String, icon: String?, iconColor: String?) {
        calls.add("setFolderIcon:$path:$icon:$iconColor")
        lastFolderIconSet = Triple(path, icon, iconColor)
    }

    override suspend fun renameFolder(path: String, newName: String) {
        calls.add("renameFolder:$path:$newName")
    }

    override suspend fun moveFolder(path: String, newParent: String?) {
        calls.add("moveFolder:$path:$newParent")
    }

    override suspend fun deleteFolder(path: String) {
        calls.add("deleteFolder:$path")
        deletedFolders.add(path)
    }

    override suspend fun duplicate(id: String, title: String): String = "dup-$id"

    override suspend fun isBookmarked(itemType: String, itemId: String): Boolean = false

    override suspend fun toggleBookmark(itemType: String, itemId: String): Boolean = true

    override suspend fun setIcon(id: String, icon: String?, iconColor: String?) {
        calls.add("setIcon:$id:$icon:$iconColor")
        lastIconSet = Triple(id, icon, iconColor)
    }

    override suspend fun setTags(id: String, tags: List<String>) {
        calls.add("setTags:$id:${tags.joinToString(",")}")
        failOnSetTags?.let { throw it }
        lastTagsSet = id to tags
    }
}

internal class FakeTagAdmin(var items: MutableList<TagItem> = ArrayList()) : TagAdmin {
    val calls = ArrayList<String>()
    var failNext: UserFacingError? = null

    private fun <T> nextResult(value: T): TagAdminResult<T> {
        val failure = failNext
        if (failure != null) {
            failNext = null
            return TagAdminResult.Failure(failure)
        }
        return TagAdminResult.Success(value)
    }

    override suspend fun tagList(): TagAdminResult<List<TagItem>> = nextResult(items.toList())

    override suspend fun renameTag(old: String, new: String): TagAdminResult<UInt> {
        calls.add("rename:$old->$new")
        return nextResult(1u)
    }

    override suspend fun mergeTag(source: String, target: String): TagAdminResult<UInt> {
        calls.add("merge:$source->$target")
        return nextResult(2u)
    }

    override suspend fun deleteTag(tag: String): TagAdminResult<UInt> {
        calls.add("delete:$tag")
        return nextResult(1u)
    }

    override suspend fun setTagColor(tag: String, color: String): TagAdminResult<Unit> {
        calls.add("color:$tag=$color")
        return nextResult(Unit)
    }

    override suspend fun setTagIcon(tag: String, icon: String?): TagAdminResult<Unit> {
        calls.add("icon:$tag=$icon")
        return nextResult(Unit)
    }

    companion object {
        fun sampleFailure(): UserFacingError = UserFacingError(
            code = ErrorCode("tag_failed"),
            title = "Tag failed",
            guidance = "Could not update tag",
            recourse = UserFacingError.Recourse.RETRY,
            isUserVisible = true
        )
    }
}

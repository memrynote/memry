package com.memrynote.app.features.notes

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.Log
import com.memrynote.core.BlockEdit
import com.memrynote.core.NotesWriter
import com.memrynote.core.PrivateLocalDevice
import com.memrynote.core.SecureStore
import com.memrynote.core.Vault
import java.util.Locale
import java.util.UUID

data class NoteExport(val title: String, val text: String) {
    val contents: String
        get() = if (title.isEmpty()) text else "$title\n\n$text"
}

@Suppress("TooManyFunctions")
interface NotesWriting {
    suspend fun create(title: String, folderPath: String?): String

    suspend fun rename(id: String, title: String)

    suspend fun move(id: String, folderPath: String?)

    suspend fun delete(id: String)

    suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?): String

    suspend fun createFolder(path: String)

    suspend fun setFolderIcon(path: String, icon: String?, iconColor: String? = null)

    suspend fun renameFolder(path: String, newName: String)

    suspend fun moveFolder(path: String, newParent: String?)

    suspend fun deleteFolder(path: String)

    suspend fun duplicate(id: String, title: String): String?

    suspend fun isBookmarked(itemType: String, itemId: String): Boolean

    suspend fun toggleBookmark(itemType: String, itemId: String): Boolean

    suspend fun setIcon(id: String, icon: String?, iconColor: String? = null)

    suspend fun setTags(id: String, tags: List<String>)

    suspend fun fullWidth(id: String): Boolean? = null

    suspend fun setFullWidth(id: String, fullWidth: Boolean) = Unit

    suspend fun addReminder(noteId: String, remindAt: String, title: String?): String = ""

    suspend fun dismissReminder(id: String) = Unit
}

@Suppress("TooManyFunctions")
class CoreNotesWriter(
    private val vault: Vault,
    private val store: SecureStore,
    private val executor: CoreExecutor,
    private val storageLog: Log = Log.storage,
    private val privateDevice: PrivateLocalDevice? = null
) : NotesWriting {
    private fun writer(): NotesWriter = privateDevice?.notesWriter(vault) ?: vault.notesWriter(store)

    @Suppress("TooGenericExceptionCaught")
    override suspend fun create(title: String, folderPath: String?): String = executor.run {
        val active = writer()
        val id = active.create(title = title, folderPath = folderPath)
        try {
            active.editBlock(
                noteId = id,
                edit =
                    BlockEdit.InsertParagraph(
                        afterBlockId = null,
                        text = "",
                        newBlockId = UUID.randomUUID().toString().lowercase(Locale.ROOT)
                    )
            )
        } catch (_: Throwable) {
            storageLog.error("a new note's first paragraph did not land")
        }
        id
    }

    override suspend fun rename(id: String, title: String) {
        executor.run { writer().rename(id = id, title = title) }
    }

    override suspend fun move(id: String, folderPath: String?) {
        executor.run { writer().moveToFolder(id = id, folderPath = folderPath) }
    }

    override suspend fun delete(id: String) {
        executor.run { writer().delete(id = id) }
    }

    override suspend fun createFromTemplate(templateId: String, title: String, folderPath: String?): String =
        executor.run {
            writer().createFromTemplate(
                templateId = templateId,
                title = title,
                folderPath = folderPath
            )
        }

    override suspend fun createFolder(path: String) {
        executor.run { writer().createFolder(path = path, icon = null) }
    }

    override suspend fun setFolderIcon(path: String, icon: String?, iconColor: String?) {
        executor.run { writer().setFolderIconWithColor(path = path, icon = icon, iconColor = iconColor) }
    }

    override suspend fun renameFolder(path: String, newName: String) {
        executor.run { writer().renameFolder(path = path, newName = newName) }
    }

    override suspend fun moveFolder(path: String, newParent: String?) {
        executor.run { writer().moveFolder(path = path, newParent = newParent) }
    }

    override suspend fun deleteFolder(path: String) {
        executor.run { writer().deleteFolder(path = path) }
    }

    override suspend fun duplicate(id: String, title: String): String? =
        executor.run { writer().duplicate(sourceId = id, title = title) }

    override suspend fun isBookmarked(itemType: String, itemId: String): Boolean =
        executor.run { vault.notes().isBookmarked(itemType = itemType, itemId = itemId) }

    override suspend fun toggleBookmark(itemType: String, itemId: String): Boolean =
        executor.run { writer().toggleBookmark(itemType = itemType, itemId = itemId) }

    override suspend fun setIcon(id: String, icon: String?, iconColor: String?) {
        executor.run { writer().setIconWithColor(id = id, icon = icon, iconColor = iconColor) }
    }

    override suspend fun setTags(id: String, tags: List<String>) {
        executor.run { writer().setTags(id = id, tags = tags) }
    }

    override suspend fun fullWidth(id: String): Boolean? = executor.run { vault.notes().fullWidth(id) }

    override suspend fun setFullWidth(id: String, fullWidth: Boolean) {
        executor.run { writer().setFullWidth(id = id, fullWidth = fullWidth) }
    }

    override suspend fun addReminder(noteId: String, remindAt: String, title: String?): String =
        executor.run { writer().addReminder(noteId = noteId, remindAt = remindAt, title = title) }

    override suspend fun dismissReminder(id: String) {
        executor.run { writer().dismissReminder(id = id) }
    }
}

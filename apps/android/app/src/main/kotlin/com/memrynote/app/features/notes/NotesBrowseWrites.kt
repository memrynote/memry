@file:Suppress("TooManyFunctions")

package com.memrynote.app.features.notes

import com.memrynote.app.core.LogDetail
import kotlinx.coroutines.CancellationException

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.createNote(folderPath: String?, title: String = ""): String? {
    val activeWriter = writer ?: return null
    val destination = folderPath ?: newNotesFolderProvider()
    return try {
        val id = activeWriter.create(title = title, folderPath = destination)
        storageLog.info("created a note", LogDetail.Count(1))
        telemetry.noteCreated()
        finishWrite()
        id
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a note could not be created", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
        null
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.createNoteFromTemplate(templateId: String, title: String, folderPath: String?): String? {
    val activeWriter = writer ?: return null
    val destination = folderPath ?: newNotesFolderProvider()
    return try {
        val id = activeWriter.createFromTemplate(templateId = templateId, title = title, folderPath = destination)
        storageLog.info("created a note from a template", LogDetail.Count(1))
        telemetry.noteCreated()
        finishWrite()
        id
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a note could not be created from a template", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
        null
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.renameNote(id: String, title: String) {
    val activeWriter = writer ?: return
    try {
        activeWriter.rename(id = id, title = title)
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a note could not be renamed", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.moveNote(id: String, folderPath: String?) {
    val activeWriter = writer ?: return
    try {
        activeWriter.move(id = id, folderPath = folderPath)
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a note could not be moved", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.deleteNote(id: String) {
    val activeWriter = writer ?: return
    try {
        activeWriter.delete(id = id)
        telemetry.noteDeleted()
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a note could not be deleted", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.setNoteIcon(id: String, icon: String?, iconColor: String? = null) {
    val activeWriter = writer ?: return
    if (!canSetIcon) return
    try {
        activeWriter.setIcon(id = id, icon = icon, iconColor = iconColor)
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a note icon could not be set", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.exportNote(id: String): NoteExport? = try {
    val initial = reader.read(id)
    if (initial == null) {
        null
    } else {
        val current =
            if (!initial.body.present && filler != null) {
                filler.fetchNoteBody(id)
                reader.read(id) ?: initial
            } else {
                initial
            }
        NoteExport(title = current.summary.title, text = current.body.text)
    }
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Throwable) {
    val mapped = mapping().userFacing(error)
    storageLog.error("a note could not be read for sharing", LogDetail.Code(mapped.code))
    setWriteFailure(mapped)
    null
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.createFolder(name: String, parent: String?): String? {
    val activeWriter = writer
    val trimmed = name.trim()
    if (activeWriter == null || trimmed.isEmpty()) return null
    val path = if (parent != null) "$parent/$trimmed" else trimmed
    return try {
        activeWriter.createFolder(path = path)
        finishWrite()
        path
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a folder could not be created", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
        null
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.setFolderIcon(path: String, icon: String?, iconColor: String? = null) {
    val activeWriter = writer ?: return
    try {
        activeWriter.setFolderIcon(path = path, icon = icon, iconColor = iconColor)
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a folder icon could not be set", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.renameFolder(path: String, name: String) {
    val activeWriter = writer ?: return
    val trimmed = name.trim()
    val currentName = path.substringAfterLast('/')
    if (trimmed.isEmpty() || trimmed == currentName) return
    try {
        activeWriter.renameFolder(path = path, newName = trimmed)
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a folder could not be renamed", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.moveFolder(path: String, parent: String?) {
    val activeWriter = writer ?: return
    try {
        activeWriter.moveFolder(path = path, newParent = parent)
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a folder could not be moved", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
    }
}

@Suppress("TooGenericExceptionCaught")
suspend fun NotesBrowseStore.deleteFolder(path: String) {
    val activeWriter = writer
    val currentOutline = outline
    val node = currentOutline?.node(path)
    if (activeWriter == null || currentOutline == null || node == null) return
    try {
        for (note in node.subtreeNotes) {
            activeWriter.delete(note.id)
        }
        if (currentOutline.hasConfiguredFolder(path)) {
            activeWriter.deleteFolder(path)
        }
        storageLog.info("deleted a folder", LogDetail.Count(node.subtreeNotes.size))
        finishWrite()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Throwable) {
        val mapped = mapping().userFacing(error)
        storageLog.error("a folder could not be deleted", LogDetail.Code(mapped.code))
        setWriteFailure(mapped)
        finishWrite()
    }
}

private suspend fun NotesBrowseStore.finishWrite() {
    linkIndexStore.invalidate()
    requestSyncProvider()
    reload()
}

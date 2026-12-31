package com.memrynote.app.editor.metadata

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.features.notes.NotesTelemetry
import com.memrynote.core.NotesWriter
import com.memrynote.core.ProjectItem
import com.memrynote.core.SecureStore
import com.memrynote.core.Vault

interface NoteMetadataWriting {
    suspend fun rename(id: String, title: String)
    suspend fun setIcon(id: String, icon: String?, color: String?)
    suspend fun setTags(id: String, tags: List<String>)
    suspend fun setAliases(id: String, aliases: List<String>)
    suspend fun setCover(id: String, url: String?, offsetY: Double)
    suspend fun setProperty(id: String, name: String, valueJson: String)
    suspend fun clearProperty(id: String, name: String)
    suspend fun renameProperty(id: String, from: String, to: String)
    suspend fun reorderProperties(id: String, names: List<String>)
    suspend fun ensurePropertyDefinition(name: String, type: String)
    suspend fun projects(): List<ProjectItem>
}

@Suppress("TooManyFunctions")
class CoreNoteMetadataWriter(
    private val vault: Vault,
    private val store: SecureStore,
    private val executor: CoreExecutor,
    private val telemetry: NotesTelemetry
) : NoteMetadataWriting {
    private suspend fun update(id: String, write: (NotesWriter) -> Unit) {
        executor.run { vault.notesWriter(store).use(write) }
        telemetry.noteUpdated(id)
    }

    override suspend fun rename(id: String, title: String) =
        executor.run { vault.notesWriter(store).use { it.rename(id, title) } }

    override suspend fun setAliases(id: String, aliases: List<String>) =
        executor.run { vault.notesWriter(store).use { it.setAliases(id, aliases) } }

    override suspend fun setIcon(id: String, icon: String?, color: String?) =
        update(id) { it.setIconWithColor(id, icon, color) }

    override suspend fun setCover(id: String, url: String?, offsetY: Double) =
        update(id) { it.setCover(id, url, offsetY) }

    override suspend fun setTags(id: String, tags: List<String>) = update(id) { it.setTags(id, tags) }

    override suspend fun setProperty(id: String, name: String, valueJson: String) =
        update(id) { it.setProperty(id, name, valueJson) }

    override suspend fun clearProperty(id: String, name: String) = update(id) { it.clearProperty(id, name) }

    override suspend fun renameProperty(id: String, from: String, to: String) =
        update(id) { it.renameProperty(id, from, to) }

    override suspend fun reorderProperties(id: String, names: List<String>) =
        update(id) { it.reorderProperties(id, names) }

    override suspend fun ensurePropertyDefinition(name: String, type: String) =
        executor.run { vault.tasks(store).use { it.ensurePropertyDefinition(name, type) } }

    override suspend fun projects(): List<ProjectItem> =
        executor.run { vault.tasks(store).use { it.projects(includeArchived = true) } }
}

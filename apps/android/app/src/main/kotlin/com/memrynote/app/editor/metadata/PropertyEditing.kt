package com.memrynote.app.editor.metadata

import com.memrynote.core.NoteProperty

interface PropertyEditing {
    fun propertyDraft(property: NoteProperty, kind: NotePropertyKind): MetadataDraft
    fun commitProperty(name: String, keepFocus: Boolean = false)
    fun choose(name: String, value: String)
    fun clear(name: String, kind: NotePropertyKind)
    fun toggleCheck(name: String)
    fun changeList(name: String, kind: NotePropertyKind, value: String, add: Boolean? = null)
    fun renameProperty(name: String, typed: String)
    fun reorderProperties(order: List<String>)
}

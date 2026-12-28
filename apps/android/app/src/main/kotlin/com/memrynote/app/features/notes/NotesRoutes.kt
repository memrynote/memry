package com.memrynote.app.features.notes

import com.memrynote.app.app.shell.ShellRoute
import kotlinx.serialization.Serializable

@Serializable
data class NoteRoute(val id: String, val heading: String? = null) : ShellRoute {
    override val hidesNavigationBar: Boolean
        get() = true
}

@Serializable
data class FolderRoute(val path: String) : ShellRoute

@Serializable
data class TagRoute(val name: String) : ShellRoute

@Serializable
data object TagListRoute : ShellRoute

@Serializable
data object BookmarkListRoute : ShellRoute

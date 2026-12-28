package com.memrynote.app.features.notes

import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.app.shell.ShellDestination
import com.memrynote.app.app.shell.ShellNavigator
import com.memrynote.app.app.shell.VaultTab
import com.memrynote.app.features.folders.FolderScreen
import com.memrynote.app.features.notes.tags.TagListScreen
import com.memrynote.app.features.notes.tags.TaggedNotesScreen
import com.memrynote.app.features.notes.tags.TaggedNotesStore
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

fun registerNotesFeature(graph: VaultGraph) {
    registerNotesRoot(graph)
    registerNotesEntries(graph)
    registerNotesNewNote(graph)
}

private fun registerNotesRoot(graph: VaultGraph) {
    val shell = graph.shell
    shell.root(VaultTab.NOTES) {
        val browseStore = graph.notesBrowseStore
        val nav = graph.navigator
        NotesRootScreen(
            store = browseStore,
            onOpenNote = { id -> nav.push(NoteRoute(id)) },
            onOpenFolder = { path -> nav.push(FolderRoute(path)) },
            onOpenTag = { name -> nav.push(TagRoute(name)) },
            onOpenTagList = { nav.push(TagListRoute) },
            onOpenBookmarkList = { nav.push(BookmarkListRoute) },
            onOpenJournalDay = { date -> nav.openJournalDay(date) },
            onOpenTask = { id -> nav.openTask(id) },
            onOpenSearch = shell.search?.let { factory -> { nav.present(factory()) } }
        )
    }
}

@Suppress("LongMethod")
private fun registerNotesEntries(graph: VaultGraph) {
    graph.shell.entries { navigator ->
        entry<NoteRoute> { route ->
            val browseStore = graph.notesBrowseStore
            LaunchedEffect(browseStore) { browseStore.loadIfNeeded() }
            val phase by browseStore.phase.collectAsStateWithLifecycle()
            val title = (phase as? BrowsePhase.Ready)?.outline?.allNotes?.firstOrNull { it.id == route.id }?.title
            NoteStubScreen(noteTitle = title, onBack = { navigator.back() })
        }
        entry<FolderRoute> { route ->
            FolderScreen(
                folderPath = route.path,
                store = graph.notesBrowseStore,
                onBack = { navigator.back() },
                onOpenFolder = { path -> navigator.push(FolderRoute(path)) },
                onOpenNote = { id -> navigator.push(NoteRoute(id)) }
            )
        }
        entry<TagListRoute> {
            val browseStore = graph.notesBrowseStore
            LaunchedEffect(browseStore) { browseStore.loadIfNeeded() }
            val tags by browseStore.tags.collectAsStateWithLifecycle()
            TagListScreen(
                tags = tags,
                onRefresh = { browseStore.launchAction { refreshOrLoad() } },
                onBack = { navigator.back() },
                onOpenTag = { name -> navigator.push(TagRoute(name)) }
            )
        }
        entry<BookmarkListRoute> {
            val browseStore = graph.notesBrowseStore
            LaunchedEffect(browseStore) { browseStore.loadIfNeeded() }
            val bookmarks by browseStore.bookmarks.collectAsStateWithLifecycle()
            BookmarkListScreen(
                bookmarks = bookmarks,
                onRefresh = { browseStore.launchAction { refreshOrLoad() } },
                onBack = { navigator.back() },
                onOpenNote = { id -> navigator.push(NoteRoute(id)) },
                onOpenFolder = { path -> navigator.push(FolderRoute(path)) },
                onOpenTag = { name -> navigator.push(TagRoute(name)) },
                onOpenJournalDay = { date -> navigator.openJournalDay(date) },
                onOpenTask = { id -> navigator.openTask(id) }
            )
        }
        entry<TagRoute> { route ->
            val browseStore = graph.notesBrowseStore
            val tagStore =
                graph.screenStore("notes.tag.${route.name}") {
                    TaggedNotesStore(
                        initialTag = route.name,
                        reader = graph.notesReader,
                        browse = browseStore,
                        tagAdmin = graph.tagAdmin,
                        mapping = { graph.app.errorMapping },
                        scope = graph.scope
                    )
                }
            TaggedNotesScreen(
                store = tagStore,
                browse = browseStore,
                onBack = { navigator.back() },
                onOpenNote = { id -> navigator.push(NoteRoute(id)) },
                onTagRenamedOrMerged = { nextTag -> replaceTopTagRoute(navigator, nextTag) }
            )
        }
    }
}

private fun registerNotesNewNote(graph: VaultGraph) {
    graph.shell.newNote = {
        val browseStore = graph.notesBrowseStore
        browseStore.launchAction {
            val id = createNote(folderPath = null)
            if (id != null) {
                val nav = graph.navigator
                nav.dismiss()
                nav.select(VaultTab.NOTES)
                nav.reset(VaultTab.NOTES, listOf(NoteRoute(id)))
            }
        }
    }
}

fun registerNotesNavigatorDestinations(navigator: ShellNavigator) {
    navigator.register(ShellDestination.NOTE) { id ->
        navigator.select(VaultTab.NOTES)
        navigator.reset(VaultTab.NOTES, listOf(NoteRoute(id)))
    }
}

fun observeNotesSyncSignals(graph: VaultGraph, store: NotesBrowseStore) {
    graph.scope.launch {
        graph.firstSyncLanded.drop(1).collect {
            store.refresh()
        }
    }
    graph.scope.launch {
        graph.bodyLanded.collect {
            store.refresh()
        }
    }
    graph.scope.launch {
        graph.syncPasses.drop(1).collect {
            store.refresh()
        }
    }
}

private fun replaceTopTagRoute(navigator: ShellNavigator, nextTag: String) {
    val activeTab = navigator.shown.value
    val current = navigator.stack(activeTab).map { it.route }
    if (current.isNotEmpty() && current.last() is TagRoute) {
        navigator.replace(activeTab, current.dropLast(1) + TagRoute(nextTag))
    }
}

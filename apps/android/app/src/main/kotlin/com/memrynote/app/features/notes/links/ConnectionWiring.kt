package com.memrynote.app.features.notes.links

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.app.shell.ShellDestination
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.NoteRoute
import com.memrynote.app.features.notes.page.NoteMenuEntry
import com.memrynote.app.features.notes.page.NotePageStore
import com.memrynote.app.features.notes.page.NotePhase
import com.memrynote.app.features.notes.page.PageSection
import com.memrynote.app.features.notes.reminders.NoteRemindersSlot
import com.memrynote.app.features.notes.reminders.ReminderDialogs
import com.memrynote.app.features.notes.reminders.rememberNoteRemindersStore
import com.memrynote.app.features.notes.review.ReviewCommentsSection
import com.memrynote.app.features.notes.review.ReviewMarks

fun registerConnections(graph: VaultGraph) {
    graph.notePageSlots.afterBody.add(
        PageSection("review", PageSection.ORDER_REVIEW) { page, detail ->
            val comments by page.comments.collectAsStateWithLifecycle()
            ReviewCommentsSection(
                remember(comments, detail.body.text) {
                    ReviewMarks.resolved(comments, detail.body.text)
                }
            )
        }
    )
    graph.notePageSlots.menuBacklinks.add(
        NoteMenuEntry("backlinks") { page, dismiss ->
            val store = graph.connections(page)
            DropdownMenuItem(
                text = { Text(stringResource(R.string.connections_backlinks)) },
                leadingIcon = { Icon(MemryIcons.link, null) },
                modifier = Modifier.testTag("note.menu.backlinks"),
                onClick = {
                    dismiss()
                    store.showSheet(true)
                }
            )
        }
    )
    graph.notePageSlots.afterBody.add(
        PageSection("connections", PageSection.ORDER_CONNECTIONS) { page, detail ->
            ConnectionSection(graph, page, detail.summary.title)
        }
    )
}

@Composable
private fun VaultGraph.connections(page: NotePageStore) = screenStore("connections:${page.route.id}") {
    NoteConnectionsStore(page.route.id, page.reader, page.mapping)
}

private fun VaultGraph.navigation() = ConnectionNavigation(
    openNote = { navigator.push(NoteRoute(it)) },
    openDay = if (navigator.canOpen(ShellDestination.JOURNAL_DAY)) navigator::openJournalDay else null,
    openTask = if (navigator.canOpen(ShellDestination.TASK)) navigator::openTask else null
)

@Composable
fun ConnectionEffects(graph: VaultGraph, page: NotePageStore) {
    val store = graph.connections(page)
    val index by graph.searchIndex.collectAsStateWithLifecycle()
    val completed = index?.completed?.collectAsStateWithLifecycle()?.value
    val backlinks by store.backlinks.collectAsStateWithLifecycle()
    val mentions by store.mentions.collectAsStateWithLifecycle()
    val phase by page.phase.collectAsStateWithLifecycle()
    val passes by graph.syncPasses.collectAsStateWithLifecycle()
    LaunchedEffect(store, completed, backlinks.order) { store.loadBacklinks(index?.search) }
    if (backlinks.showingSheet) BacklinksSheet(backlinks, graph.navigation()) { store.showSheet(false) }
    if (phase !is NotePhase.Ready) return
    LaunchedEffect(store, phase, passes, completed) { store.loadTasks() }
    if (!page.isJournalDay) {
        val reminders = rememberNoteRemindersStore(graph, page.route.id)
        LaunchedEffect(reminders, passes, completed) { reminders.load() }
        ReminderDialogs(reminders)
        LaunchedEffect(store, completed, mentions.expanded) {
            store.loadMentions(index?.search, graph.notesWriter != null)
        }
    }
}

@Composable
private fun ConnectionSection(graph: VaultGraph, page: NotePageStore, title: String) {
    val store = graph.connections(page)
    val backlinks by store.backlinks.collectAsStateWithLifecycle()
    val tasks by store.tasks.collectAsStateWithLifecycle()
    val reminders = if (!page.isJournalDay) rememberNoteRemindersStore(graph, page.route.id) else null
    val live = reminders?.live?.collectAsStateWithLifecycle()?.value.orEmpty()
    val navigation = graph.navigation()
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
        NoteConnections(backlinks, tasks, live.isNotEmpty(), store::orderBy, navigation) {
            if (reminders != null) NoteRemindersSlot(reminders, graph.app.notificationCenter)
        }
        if (live.isEmpty()) reminders?.failure?.collectAsStateWithLifecycle()?.value?.let { ErrorNotice(error = it) }
        if (!page.isJournalDay) {
            val index by graph.searchIndex.collectAsStateWithLifecycle()
            val mentions by store.mentions.collectAsStateWithLifecycle()
            val linker = remember(graph) {
                graph.notesWriter?.let {
                    CoreMentionLinker(graph.vault, graph.app.secureStore, graph.app.executor, graph.signals.bodies)
                }
            }
            UnlinkedMentionsSection(
                mentions,
                navigation,
                store::toggle,
                linker?.let {
                    { row, position ->
                        page.launchAction {
                            if (store.link(row, position, title, it)) graph.requestSync() else index?.schedule()
                        }
                    }
                }
            )
        }
    }
}

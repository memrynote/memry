package com.memrynote.app.features.tasks.projects

import android.icu.text.BreakIterator
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.filters.Choice
import com.memrynote.app.features.tasks.store.ProjectForm
import com.memrynote.app.features.tasks.store.ProjectIconValue
import com.memrynote.app.features.tasks.store.StatusForm
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.deleteProject
import com.memrynote.app.features.tasks.store.saveProject
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.core.ProjectItem

private const val NAME_LIMIT = 50
private const val BODY_LIMIT = 200
private const val STATUS_LIMIT = 30
private const val BODY_LINES = 6

private val colors = mapOf(
    "#6b7280" to R.string.design_icon_color_default,
    "#ef4444" to R.string.design_icon_color_red,
    "#f59e0b" to R.string.design_icon_color_orange,
    "#eab308" to R.string.design_icon_color_yellow,
    "#10b981" to R.string.design_icon_color_green,
    "#14b8a6" to R.string.design_icon_color_teal,
    "#3b82f6" to R.string.design_icon_color_blue,
    "#6366f1" to R.string.design_icon_color_indigo,
    "#8b5cf6" to R.string.design_icon_color_purple,
    "#ec4899" to R.string.design_icon_color_pink
)

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
fun ProjectEditor(
    store: TasksStore,
    project: ProjectItem?,
    close: () -> Unit,
    saved: (String) -> Unit = {},
    deleted: () -> Unit = close
) {
    val initial = rememberSaveable(stateSaver = ProjectForm.saver) { mutableStateOf(ProjectForm.from(project)) }.value
    var form by rememberSaveable(stateSaver = ProjectForm.saver) { mutableStateOf(initial) }
    var statuses by rememberSaveable { mutableStateOf(false) }
    var discard by rememberSaveable { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val failure by store.failure.collectAsStateWithLifecycle()
    val title = when {
        statuses -> R.string.tasks_project_statuses
        project == null -> R.string.tasks_project_new_project
        else -> R.string.tasks_project_edit_project
    }
    fun back() {
        when {
            statuses -> statuses = false
            form != initial -> discard = true
            else -> close()
        }
    }
    Dialog(onDismissRequest = ::back, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(stringResource(title)) },
                    navigationIcon = {
                        IconButton(onClick = ::back) { Icon(MemryIcons.back, stringResource(R.string.design_back)) }
                    },
                    actions = {
                        if (!statuses) {
                            TextButton(
                                enabled = form.error == null && form != initial && !saving,
                                onClick = {
                                    saving = true
                                    val draft = form.draft(initial.takeIf { project != null })
                                    store.launchAction {
                                        val id = saveProject(project?.id, draft)
                                        saving = false
                                        if (id != null) {
                                            close()
                                            saved(id)
                                        }
                                    }
                                }
                            ) {
                                val label = if (project ==
                                    null
                                ) {
                                    R.string.tasks_project_create
                                } else {
                                    R.string.tasks_filter_confirm
                                }
                                Text(stringResource(label))
                            }
                        }
                    }
                )
            }
        ) { padding ->
            Column(
                Modifier.padding(padding).imePadding().verticalScroll(rememberScrollState())
                    .padding(Tokens.Space.screenInline),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
            ) {
                failure?.let { ErrorNotice(error = it) }
                form.error?.let { Text(stringResource(it), color = Tokens.Interaction.destructive.color) }
                if (statuses) {
                    Statuses(form) { form = it }
                } else {
                    ProjectFields(form, project == null) { form = it }
                    TextButton(onClick = { statuses = true }) {
                        Text(stringResource(R.string.tasks_project_statuses) + " · " + form.statuses.size)
                    }
                    if (project?.isInbox == false) {
                        TextButton(onClick = { deleting = true }) {
                            Text(stringResource(R.string.tasks_project_delete_project))
                        }
                    }
                }
            }
        }
        if (deleting && project != null) ProjectDelete(store, project, { deleting = false }, deleted)
        if (discard) {
            AlertDialog(
                onDismissRequest = { discard = false },
                title = { Text(stringResource(R.string.tasks_project_unsaved_changes)) },
                confirmButton = {
                    TextButton(onClick = close) { Text(stringResource(R.string.tasks_project_discard)) }
                },
                dismissButton = {
                    TextButton(onClick = { discard = false }) { Text(stringResource(R.string.tasks_row_cancel)) }
                }
            )
        }
    }
}

@Composable
private fun ProjectFields(form: ProjectForm, creating: Boolean, change: (ProjectForm) -> Unit) {
    var editingIcon by rememberSaveable { mutableStateOf(false) }
    val emoji = ProjectIconValue.emoji(form.icon)
    val focus = remember { FocusRequester() }
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { editingIcon = !editingIcon }) {
            if (emoji == null) TaskProjectDot(form.color) else Text(emoji)
        }
        OutlinedTextField(
            form.name,
            { change(form.copy(name = it.take(NAME_LIMIT))) },
            label = { Text(stringResource(R.string.tasks_project_project_name)) },
            singleLine = true,
            modifier = Modifier.focusRequester(focus).testTag("tasks.project.name")
        )
    }
    LaunchedEffect(Unit) { if (creating) focus.requestFocus() }
    if (editingIcon) {
        OutlinedTextField(
            emoji.orEmpty(),
            { text ->
                val boundary = BreakIterator.getCharacterInstance().apply { setText(text) }
                val last = if (text.isEmpty()) null else text.substring(boundary.preceding(text.length))
                val typed = ProjectIconValue.emoji(last).orEmpty()
                change(form.copy(icon = ProjectIconValue.saved(form.icon, typed)))
            },
            label = { Text(stringResource(R.string.tasks_project_emoji_field)) }
        )
        TextButton(onClick = { change(form.copy(icon = "Folder")) }) {
            Text(stringResource(R.string.tasks_project_remove_icon))
        }
    }
    FlowRow {
        for ((hex, label) in colors) {
            val name = stringResource(label)
            val picked = hex.equals(form.color, true)
            IconButton(
                onClick = { change(form.copy(color = hex)) },
                modifier = Modifier.semantics {
                    stateDescription = name
                    selected = picked
                }
            ) {
                if (picked) Icon(MemryIcons.check, name, tint = Tokens.Palette.color(hex)) else TaskProjectDot(hex)
            }
        }
    }
    OutlinedTextField(
        form.description,
        { change(form.copy(description = it.take(BODY_LIMIT))) },
        label = { Text(stringResource(R.string.tasks_project_description_optional)) },
        maxLines = BODY_LINES,
        modifier = Modifier.fillMaxWidth()
    )
}

@Composable
private fun Statuses(form: ProjectForm, change: (ProjectForm) -> Unit) {
    val palette = colors.mapValues { stringResource(it.value) }
    val types = mapOf(
        "todo" to stringResource(R.string.tasks_status_todo),
        "in_progress" to stringResource(R.string.tasks_status_in_progress),
        "done" to stringResource(R.string.tasks_status_done)
    )
    Text(stringResource(R.string.tasks_project_statuses_hint))
    form.statuses.forEachIndexed { i, row ->
        fun update(next: StatusForm) {
            change(form.copy(statuses = form.statuses.toMutableList().apply { set(i, next) }))
        }
        fun move(to: Int) {
            change(form.copy(statuses = form.statuses.toMutableList().apply { add(to, removeAt(i)) }))
        }
        OutlinedTextField(
            row.name,
            { update(row.copy(name = it.take(STATUS_LIMIT))) },
            label = { Text(stringResource(R.string.tasks_project_status_name)) },
            singleLine = true
        )
        FlowRow {
            Choice(stringResource(R.string.tasks_project_color), palette, listOf(row.color.lowercase())) {
                update(row.copy(color = it.first()))
            }
            Choice(stringResource(R.string.tasks_project_status_type), types, listOf(row.type)) {
                update(row.copy(type = it.first()))
            }
            IconButton(onClick = { move(i - 1) }, enabled = i > 0) {
                Icon(MemryIcons.arrowUp, stringResource(R.string.tasks_move_up))
            }
            IconButton(onClick = { move(i + 1) }, enabled = i < form.statuses.lastIndex) {
                Icon(MemryIcons.arrowDown, stringResource(R.string.tasks_move_down))
            }
            val blocker = form.blocker(row)?.let { stringResource(it) }
            IconButton(
                enabled = blocker == null,
                modifier = Modifier.semantics { if (blocker != null) stateDescription = blocker },
                onClick = { change(form.copy(statuses = form.statuses.filterIndexed { index, _ -> i != index })) }
            ) { Icon(MemryIcons.delete, stringResource(R.string.tasks_project_delete_status)) }
        }
    }
    TextButton(onClick = {
        change(form.copy(statuses = form.statuses + StatusForm(null, "", "#6b7280", "todo")))
    }) { Text(stringResource(R.string.tasks_project_add_status)) }
}

@Composable
internal fun ProjectDelete(store: TasksStore, project: ProjectItem, close: () -> Unit, deleted: () -> Unit) {
    val data by store.data.collectAsStateWithLifecycle()
    val count = data.ordered.count { it.projectId == project.id }
    val failure by store.failure.collectAsStateWithLifecycle()
    var busy by remember { mutableStateOf(false) }
    fun remove(move: Boolean) {
        busy = true
        store.launchAction {
            if (deleteProject(project.id, move)) deleted()
            busy = false
        }
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(stringResource(R.string.tasks_project_delete_project) + " · " + project.name) },
        text = {
            Column {
                failure?.let { ErrorNotice(error = it) }
                if (count > 0) {
                    Text(pluralStringResource(R.plurals.tasks_project_count, count, count))
                    TextButton(enabled = !busy, onClick = { remove(true) }) {
                        Text(stringResource(R.string.tasks_project_move_tasks_to_inbox))
                    }
                } else {
                    Text(stringResource(R.string.tasks_project_project_has_no_tasks))
                }
                Text(stringResource(R.string.tasks_project_cannot_be_undone))
            }
        },
        confirmButton = {
            TextButton(enabled = !busy, onClick = { remove(false) }) {
                val label = if (count >
                    0
                ) {
                    R.string.tasks_project_delete_all_tasks
                } else {
                    R.string.tasks_project_delete_project
                }
                Text(stringResource(label), color = Tokens.Interaction.destructive.color)
            }
        },
        dismissButton = { TextButton(onClick = close) { Text(stringResource(R.string.tasks_row_cancel)) } }
    )
}

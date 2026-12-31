package com.memrynote.app.features.notes.links

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.WikiDestination
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.core.BacklinkOrder
import com.memrynote.core.LinkedTask

@Suppress("LongParameterList")
@Composable
fun NoteConnections(
    backlinks: Backlinks,
    tasks: List<LinkedTask>,
    hasReminders: Boolean,
    onOrder: (BacklinkOrder) -> Unit,
    navigation: ConnectionNavigation,
    reminders: @Composable () -> Unit
) {
    val hasLinks = backlinks.failure != null || !backlinks.rows.isNullOrEmpty()
    if (!hasLinks && tasks.isEmpty() && !hasReminders) return
    Column(
        Modifier.fillMaxWidth().testTag("note.connections")
            .background(Tokens.Canvas.surface.color, RoundedCornerShape(Tokens.Radius.card))
            .padding(horizontal = Tokens.Space.medium, vertical = Tokens.Space.tight)
    ) {
        if (hasLinks) {
            BacklinksHeading(backlinks, onOrder)
            BacklinkRows(backlinks, navigation)
        }
        if (tasks.isNotEmpty()) {
            if (hasLinks) HorizontalDivider(color = Tokens.Line.border.color)
            GroupLabel(stringResource(R.string.connections_tasks), tasks.size)
            for (task in tasks) LinkedTaskRow(task, navigation.openTask)
        }
        if (hasReminders) {
            if (hasLinks || tasks.isNotEmpty()) HorizontalDivider(color = Tokens.Line.border.color)
            reminders()
        }
    }
}

data class ConnectionNavigation(
    val openNote: (String) -> Unit,
    val openDay: ((String) -> Unit)?,
    val openTask: ((String) -> Unit)?
)

@Composable
internal fun GroupLabel(title: String, count: Int?) {
    Row(
        Modifier.heightIn(min = Tokens.Size.minimumHitArea).semantics(mergeDescendants = true) { heading() },
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(title, style = Tokens.Typography.sectionTitle.style, color = Tokens.Text.secondary.color)
        if (count !=
            null
        ) {
            Text(count.toString(), style = Tokens.Typography.caption.style, color = Tokens.Text.tertiary.color)
        }
    }
}

@Composable
private fun BacklinksHeading(state: Backlinks, onOrder: (BacklinkOrder) -> Unit) {
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        GroupLabel(stringResource(R.string.connections_linked_from), state.rows?.size)
        if (state.failure == null) {
            var showing by remember { mutableStateOf(false) }
            val label = stringResource(R.string.connections_order)
            Box {
                TextButton(onClick = { showing = true }, modifier = Modifier.semantics { contentDescription = label }) {
                    Text(stringResource(state.order.label()), color = Tokens.Text.secondary.color)
                    Icon(MemryIcons.unfoldMore, null, tint = Tokens.Text.secondary.color)
                }
                DropdownMenu(expanded = showing, onDismissRequest = { showing = false }) {
                    for (order in BacklinkOrder.entries) {
                        DropdownMenuItem(
                            text = { Text(stringResource(order.label())) },
                            onClick = {
                                showing = false
                                onOrder(order)
                            }
                        )
                    }
                }
            }
        }
    }
}

private fun BacklinkOrder.label(): Int = when (this) {
    BacklinkOrder.RECENT -> R.string.connections_recent
    BacklinkOrder.TITLE -> R.string.notes_rename_field_label
    BacklinkOrder.OLDEST -> R.string.connections_oldest
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BacklinksSheet(state: Backlinks, navigation: ConnectionNavigation, close: () -> Unit) {
    MemrySheet(onDismissRequest = close, title = stringResource(R.string.connections_backlinks)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = Tokens.Space.screenInline)) {
            when {
                state.failure != null -> ErrorNotice(error = state.failure)

                state.rows == null -> CircularProgressIndicator()

                state.rows.isEmpty() -> {
                    Text(stringResource(R.string.connections_no_backlinks), style = Tokens.Typography.heading.style)
                    Text(stringResource(R.string.connections_empty), color = Tokens.Text.secondary.color)
                }

                else -> BacklinkRows(state, navigation, close)
            }
        }
    }
}

@Composable
private fun BacklinkRows(state: Backlinks, navigation: ConnectionNavigation, close: () -> Unit = {}) {
    if (state.failure != null) {
        ErrorNotice(error = state.failure)
    } else {
        for (entry in state.rows.orEmpty()) {
            val day = (entry.destination as? WikiDestination.JournalDay)?.date
            SourceRow(entry.id, entry.title, day, navigation, close)
        }
    }
}

@Composable
internal fun SourceRow(
    id: String,
    title: String,
    day: String?,
    navigation: ConnectionNavigation,
    leaving: () -> Unit = {}
) {
    val journal = day != null
    val hint = if (journal) stringResource(R.string.connections_journal_hint) else null
    ConnectionRow(
        icon = if (journal) MemryIcons.calendar else MemryIcons.article,
        tint = if (journal) Tokens.Task.tokenDate.color else Tokens.Task.tokenNote.color,
        title = title.ifEmpty { stringResource(R.string.notes_untitled) },
        subtitle = if (journal) stringResource(R.string.shell_tab_journal) else null,
        modifier = Modifier.testTag("note.connection.$id").clickable(
            enabled = !journal || navigation.openDay != null,
            role = Role.Button,
            onClickLabel = hint
        ) {
            leaving()
            if (day != null) navigation.openDay?.invoke(day) else navigation.openNote(id)
        }
    )
}

@Composable
private fun LinkedTaskRow(task: LinkedTask, open: ((String) -> Unit)?) {
    val due = task.dueDate?.takeIf { it.isNotBlank() }
    val subtitle = if (due != null) {
        val label = if (task.fromThisNote) R.string.connections_written_due else R.string.connections_mentions_due
        stringResource(label, TaskDates.shortDate(due, LocalLocale.current.platformLocale))
    } else {
        stringResource(if (task.fromThisNote) R.string.connections_written else R.string.connections_mentions)
    }
    val status = stringResource(if (task.isDone) R.string.notes_checklist_done else R.string.notes_checklist_not_done)
    val label = stringResource(R.string.connections_task_label, task.title, status, subtitle)
    val action = if (open == null) {
        Modifier
    } else {
        Modifier.clickable(role = Role.Button, onClickLabel = stringResource(R.string.connections_open_task)) {
            open(task.id)
        }
    }
    ConnectionRow(
        icon = if (task.isDone) MemryIcons.checkCircle else MemryIcons.checkboxUnchecked,
        tint = if (task.isDone) Tokens.Task.complete.color else Tokens.Text.secondary.color,
        title = task.title,
        subtitle = subtitle,
        done = task.isDone,
        modifier = action.semantics(mergeDescendants = true) { contentDescription = label }
    )
}

@Suppress("LongParameterList")
@Composable
private fun ConnectionRow(
    icon: ImageVector,
    tint: Color,
    title: String,
    subtitle: String?,
    modifier: Modifier = Modifier,
    done: Boolean = false
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea).padding(vertical = Tokens.Space.tight),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(icon, null, tint = tint, modifier = Modifier.size(18.dp))
        Column {
            Text(
                title,
                style = Tokens.Typography.body.style,
                color = if (done) Tokens.Text.secondary.color else Tokens.Text.primary.color,
                textDecoration = if (done) TextDecoration.LineThrough else null
            )
            if (subtitle !=
                null
            ) {
                Text(subtitle, style = Tokens.Typography.caption.style, color = Tokens.Text.secondary.color)
            }
        }
    }
}

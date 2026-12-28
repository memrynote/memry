package com.memrynote.app.features.tasks.composer

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.projectSuggestions
import com.memrynote.app.features.tasks.store.quickAddMarker
import com.memrynote.app.features.tasks.store.tagSuggestions
import com.memrynote.app.features.tasks.ui.TaskPriorityIcon
import com.memrynote.app.features.tasks.ui.TaskProjectDot
import com.memrynote.core.RelatedItemRecord
import java.util.Locale

private val SUGGESTION_ICON_SIZE = 14.dp
private val QUICK_ADD_PRIORITIES = listOf(4L to "urgent", 3L to "high", 2L to "medium", 1L to "low")

@Composable
internal fun buildQuickAddOptions(
    store: TasksStore,
    trigger: QuickAddTrigger?,
    noteMatches: List<RelatedItemRecord>
): List<QuickAddOption> {
    if (trigger == null) return emptyList()
    val query = trigger.query.lowercase(Locale.ROOT)
    return when (trigger.kind) {
        QuickAddTrigger.Kind.PRIORITY -> {
            QUICK_ADD_PRIORITIES
                .filter { (_, token) -> query.isEmpty() || token.startsWith(query) }
                .map { (level, token) ->
                    QuickAddOption(
                        id = token,
                        label = TaskListRules.priorityLabel(level).resolve(),
                        replacement = "!$token",
                        kind = QuickAddOption.Kind.Priority(level)
                    )
                }
        }

        QuickAddTrigger.Kind.PROJECT -> {
            store.projectSuggestions(trigger.query).map { project ->
                QuickAddOption(
                    id = project.id,
                    label = project.name,
                    replacement = "+${project.quickAddMarker}",
                    accessibilityLabel = stringResource(R.string.tasks_quick_add_pick_project, project.name),
                    kind = QuickAddOption.Kind.Project(project.color)
                )
            }
        }

        QuickAddTrigger.Kind.TAG -> {
            store.tagSuggestions(trigger.query).map { tag ->
                QuickAddOption(
                    id = tag,
                    label = "#$tag",
                    replacement = "#$tag",
                    kind = QuickAddOption.Kind.Tag
                )
            }
        }

        QuickAddTrigger.Kind.NOTE_LINK -> {
            noteMatches.map { note ->
                QuickAddOption(
                    id = note.id,
                    label = note.title,
                    replacement = "[[${note.title}]]",
                    accessibilityLabel = stringResource(R.string.tasks_quick_add_pick_note, note.title),
                    kind = QuickAddOption.Kind.Note
                )
            }
        }

        QuickAddTrigger.Kind.DATE_PHRASE,
        QuickAddTrigger.Kind.REPEAT -> emptyList()
    }
}

data class QuickAddOption(
    val id: String,
    val label: String,
    val replacement: String,
    val accessibilityLabel: String? = null,
    val detail: String? = null,
    val kind: Kind = Kind.PLAIN
) {
    sealed interface Kind {
        data object Plain : Kind

        data class Priority(val level: Long) : Kind

        data class Project(val color: String?) : Kind

        data object Tag : Kind

        data object Note : Kind

        companion object {
            val PLAIN: Kind = Plain
        }
    }
}

@Composable
fun QuickAddGhostPill(ghost: QuickAddGhost, onAccept: () -> Unit, modifier: Modifier = Modifier) {
    val a11y = stringResource(R.string.tasks_quick_add_accept_suggestion, ghost.text)
    Box(
        modifier = modifier.heightIn(min = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.CenterStart
    ) {
        Row(
            modifier =
                Modifier
                    .defaultMinSize(minHeight = Tokens.Size.pill)
                    .background(Tokens.Canvas.surfaceActive.color, RoundedCornerShape(percent = 50))
                    .clickable(role = Role.Button, onClick = onAccept)
                    .padding(horizontal = Tokens.Space.medium, vertical = Tokens.Space.tight)
                    .semantics(mergeDescendants = true) { contentDescription = a11y }
                    .testTag("tasks.quickAdd.acceptGhost"),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.keyboardTab,
                contentDescription = null,
                tint = Tokens.Text.tint.color,
                modifier = Modifier.size(SUGGESTION_ICON_SIZE)
            )
            Text(
                text = ghost.text,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.tint.color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
fun QuickAddSuggestionsRow(
    options: List<QuickAddOption>,
    onPick: (QuickAddOption) -> Unit,
    modifier: Modifier = Modifier
) {
    if (options.isEmpty()) return
    val rowLabel = stringResource(R.string.tasks_quick_add_suggestions)
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .semantics { contentDescription = rowLabel }
                .testTag("tasks.quickAdd.suggestions"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        for (option in options) {
            QuickAddSuggestionChip(option = option, onClick = { onPick(option) })
        }
    }
}

@Composable
private fun QuickAddSuggestionChip(option: QuickAddOption, onClick: () -> Unit) {
    val a11y = option.accessibilityLabel ?: option.label
    Box(
        modifier = Modifier.heightIn(min = Tokens.Size.minimumHitArea),
        contentAlignment = Alignment.Center
    ) {
        Row(
            modifier =
                Modifier
                    .defaultMinSize(minHeight = Tokens.Size.pill)
                    .background(Tokens.Canvas.surfaceActive.color, RoundedCornerShape(percent = 50))
                    .clickable(role = Role.Button, onClick = onClick)
                    .padding(horizontal = Tokens.Space.medium, vertical = Tokens.Space.tight)
                    .semantics(mergeDescendants = true) { contentDescription = a11y }
                    .testTag("tasks.quickAdd.suggestion.${option.label}"),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
            verticalAlignment = Alignment.CenterVertically
        ) {
            when (val kind = option.kind) {
                QuickAddOption.Kind.Plain -> Unit

                is QuickAddOption.Kind.Priority -> TaskPriorityIcon(priority = kind.level)

                is QuickAddOption.Kind.Project -> TaskProjectDot(color = kind.color)

                QuickAddOption.Kind.Tag -> {
                    Icon(
                        imageVector = MemryIcons.tag,
                        contentDescription = null,
                        tint = Tokens.Task.tokenTag.color,
                        modifier = Modifier.size(SUGGESTION_ICON_SIZE)
                    )
                }

                QuickAddOption.Kind.Note -> {
                    Icon(
                        imageVector = MemryIcons.notes,
                        contentDescription = null,
                        tint = Tokens.Task.tokenNote.color,
                        modifier = Modifier.size(SUGGESTION_ICON_SIZE)
                    )
                }
            }
            Text(
                text = option.label,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.primary.color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (option.detail != null) {
                Text(
                    text = option.detail,
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.tertiary.color,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

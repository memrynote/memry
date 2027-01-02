package com.memrynote.app.features.tasks.composer

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.CascadingMenu
import com.memrynote.app.design.MemryDefaults
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.dates.standardReminderPresets
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.tagSuggestions
import com.memrynote.app.features.tasks.ui.TaskComposerChip
import com.memrynote.app.features.tasks.ui.TaskPillIcon
import com.memrynote.core.StatusItem

private const val MAX_TAG_MENU_ITEMS = 12

@Composable
internal fun TagsChip(
    store: TasksStore,
    selectedTags: List<String>,
    onToggleTag: (String) -> Unit,
    onNewTagInline: () -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val suggestions = store.tagSuggestions(query = "").take(MAX_TAG_MENU_ITEMS)
    val label =
        when (selectedTags.size) {
            0 -> null
            1 -> "#${selectedTags.first()}"
            else -> "${selectedTags.size}"
        }
    val a11y =
        if (selectedTags.isEmpty()) {
            stringResource(R.string.tasks_composer_tags_none)
        } else {
            stringResource(R.string.tasks_row_tags, selectedTags.joinToString(", "))
        }

    Box {
        TaskComposerChip(
            text = label,
            modifier =
                Modifier
                    .clickable(role = Role.Button) { expanded = true }
                    .semantics { contentDescription = a11y }
                    .testTag("tasks.addTask.tags")
        ) {
            TaskPillIcon(icon = MemryIcons.tag)
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.background.color
        ) {
            for (tag in suggestions) {
                val checked = selectedTags.any { it.equals(tag, ignoreCase = true) }
                DropdownMenuItem(
                    text = { Text("#$tag") },
                    trailingIcon = {
                        Checkbox(
                            checked = checked,
                            onCheckedChange = null,
                            colors = MemryDefaults.checkboxColors()
                        )
                    },
                    onClick = { onToggleTag(tag) }
                )
            }
            if (suggestions.isNotEmpty()) {
                HorizontalDivider(color = Tokens.Line.border.color)
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tasks_composer_new_tag)) },
                leadingIcon = { Icon(MemryIcons.add, contentDescription = null) },
                onClick = {
                    expanded = false
                    onNewTagInline()
                },
                modifier = Modifier.testTag("tasks.addTask.newTag")
            )
        }
    }
}

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun MoreChip(
    statuses: List<StatusItem>,
    currentStatusName: String?,
    currentStatusId: String?,
    parentTitle: String?,
    startDate: String?,
    reminder: DraftReminder?,
    onReminder: (DraftReminder?) -> Unit,
    onSelectStatus: (String) -> Unit,
    onOpenParentPicker: () -> Unit,
    onOpenStartDate: () -> Unit,
    onOpenWhenSheet: (Boolean) -> Unit,
    onOpenHelp: () -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    val statusTitle = stringResource(R.string.tasks_detail_field_status)
    val parentLabel = stringResource(R.string.tasks_detail_field_parent)
    val startLabel = stringResource(R.string.tasks_detail_field_start_date)
    val moreFieldsLabel = stringResource(R.string.tasks_composer_more_fields)
    val helpLabel = stringResource(R.string.tasks_quick_add_help)
    val moreA11y = stringResource(R.string.tasks_composer_more)
    val reminderTitle = stringResource(R.string.reminders_note_menu_item)
    val custom = stringResource(R.string.tasks_custom)
    val clear = stringResource(R.string.tasks_no_reminder)
    val presets = standardReminderPresets()
    val helpIcon = MemryIcons.help

    Box {
        TaskComposerChip(
            text = null,
            modifier =
                Modifier
                    .clickable(role = Role.Button) { expanded = true }
                    .semantics { contentDescription = moreA11y }
                    .testTag("tasks.addTask.more")
        ) {
            TaskPillIcon(icon = MemryIcons.moreVert)
        }
        CascadingMenu(
            expanded = expanded,
            onDismiss = { expanded = false }
        ) {
            page("reminder", reminderTitle) {
                for (preset in presets) {
                    item(preset.label, value = preset.detail) {
                        onReminder(DraftReminder(preset.instant.toEpochMilli(), preset.id))
                    }
                }
                item(custom) { onOpenWhenSheet(true) }
                if (reminder != null) item(clear) { onReminder(null) }
            }
            page("root") {
                item(reminderTitle, opens = "reminder")
                if (statuses.isNotEmpty()) {
                    item(label = statusTitle, value = currentStatusName, opens = "status")
                }
                item(
                    label = parentLabel,
                    value = parentTitle,
                    onClick = onOpenParentPicker,
                    testTag = "tasks.addTask.more.parent"
                )
                item(
                    label = startLabel,
                    value = startDate,
                    onClick = onOpenStartDate,
                    testTag = "tasks.addTask.more.startDate"
                )
                item(
                    label = moreFieldsLabel,
                    onClick = { onOpenWhenSheet(false) },
                    testTag = "tasks.addTask.more.fields"
                )
                divider()
                item(
                    label = helpLabel,
                    icon = helpIcon,
                    onClick = onOpenHelp,
                    testTag = "tasks.addTask.more.help"
                )
            }
            if (statuses.isNotEmpty()) {
                page("status", title = statusTitle) {
                    for (status in statuses) {
                        item(
                            label = status.name,
                            selected = status.id == currentStatusId,
                            onClick = { onSelectStatus(status.id) }
                        )
                    }
                }
            }
        }
    }
}

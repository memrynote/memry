package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.InputChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailAddTag
import com.memrynote.app.features.tasks.store.detailRemoveTag
import com.memrynote.app.features.tasks.store.detailTagSuggestions
import com.memrynote.core.TaskItem

private val CLOSE_ICON_SIZE = 16.dp

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Suppress("LongMethod")
@Composable
fun TaskTagsSheet(task: TaskItem, store: TasksStore, onDismiss: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val trimmed = query.trim()
    val suggestions = store.detailTagSuggestions(query = trimmed, excluding = task.tags)
    val canCreate =
        trimmed.isNotEmpty() &&
            task.tags.none { it.equals(trimmed, ignoreCase = true) } &&
            suggestions.none { it.equals(trimmed, ignoreCase = true) }

    fun add(raw: String) {
        val cleaned = raw.trim()
        if (cleaned.isEmpty()) return
        query = ""
        val live = store.data.value.items[task.id] ?: task
        store.launchAction { detailAddTag(live, cleaned) }
    }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_detail_add_tags),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.detail.tagsSheet"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
        ) {
            if (task.tags.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
                ) {
                    for (tag in task.tags) {
                        InputChip(
                            selected = false,
                            onClick = { store.launchAction { detailRemoveTag(task, tag) } },
                            label = { Text("#$tag") },
                            trailingIcon = {
                                Icon(
                                    imageVector = MemryIcons.close,
                                    contentDescription = stringResource(R.string.tasks_detail_remove_tag, tag),
                                    modifier = Modifier.size(CLOSE_ICON_SIZE)
                                )
                            }
                        )
                    }
                }
            }

            MemryTextField(
                value = query,
                onValueChange = { query = it },
                label = stringResource(R.string.tasks_detail_add_tag),
                placeholder = stringResource(R.string.tasks_detail_add_tag),
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { add(query) }),
                modifier = Modifier.fillMaxWidth().testTag("tasks.detail.tagsSheet.field")
            )

            if (canCreate) {
                Row(
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .clickable(role = Role.Button) { add(trimmed) }
                            .testTag("tasks.detail.tagsSheet.create"),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(MemryIcons.add, contentDescription = null, tint = Tokens.Text.tint.color)
                    Text(
                        text = stringResource(R.string.tasks_detail_create_tag, "#$trimmed"),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.tint.color
                    )
                }
            }

            if (suggestions.isNotEmpty()) {
                HorizontalDivider(color = Tokens.Line.border.color)
                Column {
                    for (suggestion in suggestions) {
                        Row(
                            modifier =
                                Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = Tokens.Size.minimumHitArea)
                                    .clickable(role = Role.Button) { add(suggestion) }
                                    .testTag("tasks.detail.tagsSheet.suggestion.$suggestion"),
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(MemryIcons.tag, contentDescription = null, tint = Tokens.Text.secondary.color)
                            Text(
                                text = "#$suggestion",
                                style = Tokens.Typography.body.style,
                                color = Tokens.Text.primary.color
                            )
                        }
                    }
                }
            }
        }
    }
}

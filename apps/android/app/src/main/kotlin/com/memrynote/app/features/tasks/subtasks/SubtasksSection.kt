package com.memrynote.app.features.tasks.subtasks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.ReorderItem
import com.memrynote.app.design.ReorderState
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.core.TaskItem

const val SUBTASK_KEY_PREFIX = "subtask:"

private val PROGRESS_BAR_HEIGHT = 4.dp

@Suppress("LongParameterList")
fun LazyListScope.subtasksSection(
    parent: TaskItem,
    subtasks: List<TaskItem>,
    canAddSubtask: Boolean,
    reorderState: ReorderState,
    store: TasksStore,
    onOpenSubtask: (String) -> Unit
) {
    if (subtasks.isEmpty() && !canAddSubtask) return

    item(key = "subtasks.header") {
        SubtasksHeader(
            parent = parent,
            subtasks = subtasks,
            store = store
        )
    }

    itemsIndexed(
        items = subtasks,
        key = { _, item -> "$SUBTASK_KEY_PREFIX${item.id}" }
    ) { index, subtask ->
        ReorderItem(
            state = reorderState,
            key = "$SUBTASK_KEY_PREFIX${subtask.id}"
        ) { isDragging ->
            Column(modifier = Modifier.fillMaxWidth()) {
                SubtaskRow(
                    subtask = subtask,
                    parentId = parent.id,
                    index = index,
                    totalCount = subtasks.size,
                    isDragging = isDragging,
                    store = store,
                    onOpen = { onOpenSubtask(subtask.id) }
                )
                HorizontalDivider(color = Tokens.Line.border.color)
            }
        }
    }

    if (canAddSubtask) {
        item(key = "subtasks.add") {
            SubtaskAddField(parent = parent, store = store)
        }
    }
}

@Composable
private fun SubtasksHeader(parent: TaskItem, subtasks: List<TaskItem>, store: TasksStore) {
    val done = subtasks.count { it.isDone }
    val total = subtasks.size
    val countDescription = stringResource(R.string.tasks_subtask_count_label, done, total)

    Column(
        modifier = Modifier.fillMaxWidth().padding(top = Tokens.Space.medium),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.tasks_subtasks_title),
                style = Tokens.Typography.label.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.weight(1f).semantics { heading() }
            )
            if (total > 0) {
                Text(
                    text = stringResource(R.string.tasks_subtask_count, done, total),
                    style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                    color = Tokens.Text.tertiary.color,
                    modifier =
                        Modifier
                            .semantics { contentDescription = countDescription }
                            .testTag("tasks.subtasks.progress")
                )
                SubtaskBulkMenu(parent = parent, subtasks = subtasks, store = store)
            }
        }
        if (total > 0) {
            val fraction = done.toFloat() / total.toFloat()
            LinearProgressIndicator(
                progress = { fraction },
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .height(PROGRESS_BAR_HEIGHT)
                        .clip(RoundedCornerShape(percent = 50)),
                color = if (done == total) Tokens.Task.complete.color else Tokens.Tint.base.color,
                trackColor = Tokens.Line.border.color
            )
        }
    }
}

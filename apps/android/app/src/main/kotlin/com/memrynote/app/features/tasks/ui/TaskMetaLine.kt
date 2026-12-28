package com.memrynote.app.features.tasks.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDueLabel
import com.memrynote.app.features.tasks.store.TaskMeta

private val META_ICON_SIZE = 13.dp

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TaskMetaLine(meta: TaskMeta, modifier: Modifier = Modifier) {
    if (meta.isEmpty) return
    FlowRow(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
        itemVerticalAlignment = Alignment.CenterVertically
    ) {
        for (item in meta.items) {
            MetaItemView(item)
        }
    }
}

@Suppress("LongMethod")
@Composable
private fun MetaItemView(item: TaskMeta.Item) {
    when (item) {
        is TaskMeta.Item.Due -> {
            val day = item.label.day.resolve()
            val text =
                if (item.omittingDay) {
                    item.label.time.orEmpty()
                } else if (item.label.time != null) {
                    "$day ${item.label.time}"
                } else {
                    day
                }
            if (text.isNotEmpty()) {
                val a11y =
                    if (item.label.tone == TaskDueLabel.Tone.OVERDUE) {
                        stringResource(R.string.tasks_row_overdue_due, text)
                    } else {
                        stringResource(R.string.tasks_row_due, text)
                    }
                Text(
                    text = text,
                    style = Tokens.Typography.caption.style,
                    color = dueToneAdaptiveColor(item.label.tone).color,
                    modifier = Modifier.clearAndSetSemantics { contentDescription = a11y }
                )
            }
        }

        is TaskMeta.Item.Repeats -> {
            val repeatsLabel = stringResource(R.string.tasks_row_repeats)
            Row(
                modifier = Modifier.clearAndSetSemantics { contentDescription = repeatsLabel },
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = MemryIcons.repeat,
                    contentDescription = null,
                    tint = Tokens.Text.tertiary.color,
                    modifier = Modifier.size(META_ICON_SIZE)
                )
                if (item.progress != null) {
                    Text(
                        text = item.progress,
                        style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                        color = Tokens.Text.tertiary.color
                    )
                }
            }
        }

        is TaskMeta.Item.Subtasks -> {
            TaskSubtaskProgress(done = item.done, total = item.total)
        }

        is TaskMeta.Item.Notes -> {
            val a11y = pluralStringResource(R.plurals.tasks_row_linked_notes, item.count, item.count)
            Row(
                modifier = Modifier.clearAndSetSemantics { contentDescription = a11y },
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = MemryIcons.notes,
                    contentDescription = null,
                    tint = Tokens.Text.tertiary.color,
                    modifier = Modifier.size(META_ICON_SIZE)
                )
                if (item.count > 1) {
                    Text(
                        text = item.count.toString(),
                        style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                        color = Tokens.Text.tertiary.color
                    )
                }
            }
        }

        is TaskMeta.Item.Project -> {
            TaskProjectChip(name = item.name, color = item.color)
        }
    }
}

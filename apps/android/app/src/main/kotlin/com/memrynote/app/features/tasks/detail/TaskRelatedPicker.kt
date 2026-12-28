package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import com.memrynote.app.R
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailAddRelated
import com.memrynote.app.features.tasks.store.detailSearchRelated
import com.memrynote.core.RelatedItemRecord
import com.memrynote.core.TaskItem
import kotlinx.coroutines.delay

private const val RELATED_SEARCH_DEBOUNCE_MS = 200L

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun TaskRelatedPickerSheet(task: TaskItem, store: TasksStore, onDismiss: () -> Unit) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<RelatedItemRecord>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }

    LaunchedEffect(query, task.id, task.linkedNoteIds, task.linkedCanvasIds) {
        if (query.isNotEmpty()) {
            delay(RELATED_SEARCH_DEBOUNCE_MS)
        }
        results = store.detailSearchRelated(query = query, task = task)
        loaded = true
    }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_detail_add_related_item),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.detail.relatedPicker"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            FilterField(
                query = query,
                onQueryChange = { query = it },
                placeholder = stringResource(R.string.tasks_detail_search_related),
                modifier = Modifier.testTag("tasks.detail.relatedPicker.search")
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
            ) {
                items(results, key = { "${it.kind}:${it.id}" }) { item ->
                    Row(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = Tokens.Size.minimumHitArea)
                                .clickable(role = Role.Button) {
                                    onDismiss()
                                    store.launchAction { detailAddRelated(item, task) }
                                }
                                .testTag("tasks.detail.relatedPicker.item.${item.id}"),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        StoredIcon(
                            value = item.emoji,
                            iconColor = item.iconColor,
                            fallback = relatedKindFallbackIcon(item.kind),
                            tint = Tokens.Text.secondary.color
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = item.title,
                                style = Tokens.Typography.body.style,
                                color = Tokens.Text.primary.color,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis
                            )
                            val kindLabel =
                                when (item.kind) {
                                    "journal" -> stringResource(R.string.tasks_detail_related_kind_journal)
                                    "file" -> stringResource(R.string.tasks_detail_related_kind_file)
                                    "canvas" -> stringResource(R.string.tasks_detail_related_kind_canvas)
                                    else -> item.folderPath ?: stringResource(R.string.tasks_detail_related_kind_note)
                                }
                            Text(
                                text = kindLabel,
                                style = Tokens.Typography.caption.style,
                                color = Tokens.Text.tertiary.color,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
                if (loaded && results.isEmpty()) {
                    item(key = "empty") {
                        Text(
                            text =
                                if (query.isBlank()) {
                                    stringResource(R.string.tasks_detail_no_related_available)
                                } else {
                                    stringResource(R.string.tasks_detail_no_matching_related)
                                },
                            style = Tokens.Typography.supporting.style,
                            color = Tokens.Text.tertiary.color,
                            modifier = Modifier.padding(vertical = Tokens.Space.section)
                        )
                    }
                }
            }
        }
    }
}

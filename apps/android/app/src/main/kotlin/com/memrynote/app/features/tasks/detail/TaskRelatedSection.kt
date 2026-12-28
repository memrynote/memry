package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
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
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailLinkedItems
import com.memrynote.app.features.tasks.store.detailRemoveRelated
import com.memrynote.core.LinkedItemRecord
import com.memrynote.core.TaskItem

@Suppress("LongParameterList")
@Composable
fun TaskRelatedSection(
    task: TaskItem,
    dataVersion: Long,
    store: TasksStore,
    onOpenNote: (String) -> Unit,
    onOpenJournalDay: ((String) -> Unit)?,
    modifier: Modifier = Modifier
) {
    var linked by remember(task.id) { mutableStateOf<List<LinkedItemRecord>>(emptyList()) }

    LaunchedEffect(task.id, task.linkedNoteIds, task.linkedCanvasIds, dataVersion) {
        linked = store.detailLinkedItems(task.id)
    }

    if (linked.isEmpty()) return

    Column(
        modifier = modifier.fillMaxWidth().padding(top = Tokens.Space.medium),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
    ) {
        Text(
            text = stringResource(R.string.tasks_detail_linked),
            style = Tokens.Typography.label.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.semantics { heading() }
        )
        for (record in linked) {
            LinkedItemRow(
                record = record,
                onOpen = {
                    val item = record.item ?: return@LinkedItemRow
                    when (item.kind) {
                        "journal" -> onOpenJournalDay?.invoke(item.id)
                        "note", "file" -> onOpenNote(item.id)
                        else -> Unit
                    }
                },
                canOpen =
                    record.state == "present" &&
                        record.item != null &&
                        when (record.item?.kind) {
                            "note", "file" -> true
                            "journal" -> onOpenJournalDay != null
                            else -> false
                        },
                onRemove = { onComplete ->
                    store.launchAction {
                        detailRemoveRelated(record, task)
                        onComplete()
                    }
                }
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
private fun LinkedItemRow(
    record: LinkedItemRecord,
    canOpen: Boolean,
    onOpen: () -> Unit,
    onRemove: (() -> Unit) -> Unit
) {
    var menuExpanded by remember { mutableStateOf(false) }
    val dismissState = rememberSwipeToDismissBoxState()
    var pendingReset by remember(record.id) { mutableStateOf(false) }
    LaunchedEffect(pendingReset) {
        if (pendingReset) {
            dismissState.reset()
            pendingReset = false
        }
    }
    val item = record.item
    val fallbackTitle = stringResource(R.string.tasks_detail_related_item_fallback)
    val displayTitle =
        when (record.state) {
            "present" -> item?.title?.takeIf { it.isNotBlank() } ?: fallbackTitle

            "notOnDevice" -> item?.title?.takeIf { it.isNotBlank() }
                ?: stringResource(R.string.tasks_detail_related_kind_canvas)

            else -> stringResource(R.string.tasks_detail_related_item_missing)
        }
    val subtitle =
        when (record.state) {
            "notOnDevice" -> stringResource(R.string.tasks_detail_related_canvas_elsewhere)

            "present" ->
                when (item?.kind) {
                    "journal" -> stringResource(R.string.tasks_journal_open_in_journal)
                    "file" -> item.folderPath ?: stringResource(R.string.tasks_detail_related_kind_file)
                    "canvas" -> stringResource(R.string.tasks_detail_related_kind_canvas)
                    else -> item?.folderPath
                }

            else -> null
        }
    val removeLabel = stringResource(R.string.tasks_detail_remove_related_item, displayTitle)

    SwipeToDismissBox(
        state = dismissState,
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = true,
        onDismiss = { direction ->
            if (direction == SwipeToDismissBoxValue.EndToStart) {
                onRemove { pendingReset = true }
            }
        },
        backgroundContent = {
            Box(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .background(Tokens.Interaction.destructive.color)
                        .padding(horizontal = Tokens.Space.screenInline),
                contentAlignment = Alignment.CenterEnd
            ) {
                Icon(
                    imageVector = MemryIcons.delete,
                    contentDescription = removeLabel,
                    tint = Tokens.Tint.foreground.color
                )
            }
        }
    ) {
        Box {
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .background(Tokens.Canvas.background.color)
                        .combinedClickable(
                            onClick = { if (canOpen) onOpen() },
                            onLongClick = { menuExpanded = true }
                        )
                        .padding(vertical = Tokens.Space.tight)
                        .semantics {
                            customActions =
                                listOf(
                                    CustomAccessibilityAction(removeLabel) {
                                        onRemove {}
                                        true
                                    }
                                )
                        }
                        .testTag("tasks.detail.linked.${record.id}"),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                StoredIcon(
                    value = item?.emoji,
                    iconColor = item?.iconColor,
                    fallback = relatedKindFallbackIcon(item?.kind, record.state),
                    tint = Tokens.Text.secondary.color
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = displayTitle,
                        style = Tokens.Typography.body.style,
                        color =
                            if (record.state == "present") {
                                Tokens.Text.primary.color
                            } else {
                                Tokens.Text.secondary.color
                            },
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (!subtitle.isNullOrBlank()) {
                        Text(
                            text = subtitle,
                            style = Tokens.Typography.caption.style,
                            color = Tokens.Text.tertiary.color,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                if (canOpen) {
                    Icon(
                        imageVector = MemryIcons.chevronForward,
                        contentDescription = null,
                        tint = Tokens.Text.tertiary.color
                    )
                }
            }
            DropdownMenu(
                expanded = menuExpanded,
                onDismissRequest = { menuExpanded = false },
                containerColor = Tokens.Canvas.background.color
            ) {
                DropdownMenuItem(
                    text = { Text(removeLabel, color = Tokens.Interaction.destructive.color) },
                    leadingIcon = {
                        Icon(
                            imageVector = MemryIcons.delete,
                            contentDescription = null,
                            tint = Tokens.Interaction.destructive.color
                        )
                    },
                    onClick = {
                        menuExpanded = false
                        onRemove {}
                    }
                )
            }
        }
    }
}

@Composable
internal fun relatedKindFallbackIcon(kind: String?, state: String = "present") = when {
    state == "missing" -> MemryIcons.warning
    kind == "journal" -> MemryIcons.journal
    kind == "file" -> MemryIcons.file
    else -> MemryIcons.notes
}

package com.memrynote.app.features.notes

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.memrynote.app.R
import com.memrynote.app.design.EmptyState
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.core.NoteSummary
import java.text.NumberFormat
import kotlinx.coroutines.launch

@Suppress("LongParameterList")
@Composable
fun BrowseRowItem(
    row: BrowseRow,
    rowStyle: NoteRowStyle,
    detail: NoteRowDetail?,
    selectedFolder: String?,
    canWrite: Boolean,
    onToggleFolder: (String) -> Unit,
    onOpenFolder: ((String) -> Unit)?,
    onOpenNote: (String) -> Unit,
    onFolderLongPress: ((String, String) -> Unit)?,
    onNoteLongPress: ((NoteSummary) -> Unit)?,
    onNoteSwipeDelete: ((NoteSummary) -> Unit)?,
    modifier: Modifier = Modifier
) {
    when (val kind = row.kind) {
        is BrowseRow.Kind.Folder -> {
            val resolvedTitle =
                if (row.isPlaceholderTitle) stringResource(R.string.folders_blank_name) else row.title
            FolderRowItem(
                path = kind.path,
                title = resolvedTitle,
                isPlaceholderTitle = row.isPlaceholderTitle,
                depth = row.depth,
                icon = kind.icon,
                iconColor = kind.iconColor,
                noteCount = kind.noteCount,
                hasContents = kind.hasContents,
                isExpanded = kind.isExpanded,
                isSelected = kind.path == selectedFolder,
                onToggle = { onToggleFolder(kind.path) },
                onOpenFolder = onOpenFolder?.let { open -> { open(kind.path) } },
                onLongPress = onFolderLongPress?.let { act -> { act(kind.path, resolvedTitle) } },
                modifier = modifier
            )
        }

        is BrowseRow.Kind.Note -> {
            val resolvedTitle =
                if (row.isPlaceholderTitle) stringResource(R.string.notes_untitled) else row.title
            NoteRowItem(
                note = kind.note,
                title = resolvedTitle,
                isPlaceholderTitle = row.isPlaceholderTitle,
                depth = row.depth,
                rowStyle = rowStyle,
                detail = detail,
                canWrite = canWrite,
                onOpen = { onOpenNote(kind.note.id) },
                onLongPress = onNoteLongPress?.let { act -> { act(kind.note) } },
                onSwipeDelete = onNoteSwipeDelete?.let { act -> { act(kind.note) } },
                modifier = modifier
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Suppress("LongParameterList")
@Composable
fun FolderRowItem(
    path: String,
    title: String,
    isPlaceholderTitle: Boolean,
    depth: Int,
    icon: String?,
    iconColor: String?,
    noteCount: Int,
    hasContents: Boolean,
    isExpanded: Boolean,
    isSelected: Boolean,
    onToggle: () -> Unit,
    onOpenFolder: (() -> Unit)?,
    onLongPress: (() -> Unit)?,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    val countText = remember(noteCount, locale) { NumberFormat.getIntegerInstance(locale).format(noteCount) }
    val description =
        if (noteCount >
            0
        ) {
            pluralStringResource(R.plurals.notes_folder_a11y_count, noteCount, title, noteCount)
        } else {
            title
        }
    val stateText = folderStateText(hasContents = hasContents, isExpanded = isExpanded)
    val openLabel = stringResource(R.string.notes_action_open_folder)
    val moreActionsLabel = stringResource(R.string.notes_more_actions)
    val rowBg = if (isSelected) Tokens.Canvas.surface.color else Color.Transparent

    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Space.small)
                .background(rowBg, RoundedCornerShape(Tokens.Radius.small))
                .combinedClickable(role = Role.Button, onClick = onToggle, onLongClick = onLongPress)
                .semantics(mergeDescendants = true) {
                    contentDescription = description
                    if (stateText.isNotEmpty()) stateDescription = stateText
                    selected = isSelected
                    customActions = folderAccessibilityActions(openLabel, moreActionsLabel, onOpenFolder, onLongPress)
                }
                .testTag("folder.row.$path"),
        verticalAlignment = Alignment.CenterVertically
    ) {
        TreeRowLabel(
            depth = depth,
            disclosure = if (hasContents) isExpanded else null,
            emoji = icon,
            iconColor = iconColor,
            fallbackIcon = MemryIcons.folder,
            iconTint = Tokens.Text.secondary.color,
            title = title,
            isPlaceholderTitle = isPlaceholderTitle,
            isEmphasized = isSelected,
            modifier = Modifier.weight(1f)
        ) {
            if (!isExpanded && noteCount > 0 && !isSelected) {
                Text(
                    text = countText,
                    style = Tokens.Typography.caption.style.copy(fontFeatureSettings = "tnum"),
                    color = Tokens.Text.tertiary.color
                )
            }
        }
        if (isSelected && onOpenFolder != null) {
            FolderOpenIconButton(path = path, openLabel = openLabel, onClick = onOpenFolder)
        }
    }
}

@Composable
private fun folderStateText(hasContents: Boolean, isExpanded: Boolean): String = when {
    !hasContents -> ""
    isExpanded -> stringResource(R.string.notes_state_expanded)
    else -> stringResource(R.string.notes_state_collapsed)
}

private fun folderAccessibilityActions(
    openLabel: String,
    moreLabel: String,
    onOpenFolder: (() -> Unit)?,
    onLongPress: (() -> Unit)?
): List<CustomAccessibilityAction> = buildList {
    if (onOpenFolder != null) {
        add(
            CustomAccessibilityAction(openLabel) {
                onOpenFolder()
                true
            }
        )
    }
    if (onLongPress != null) {
        add(
            CustomAccessibilityAction(moreLabel) {
                onLongPress()
                true
            }
        )
    }
}

@Composable
private fun FolderOpenIconButton(path: String, openLabel: String, onClick: () -> Unit) {
    IconButton(
        onClick = onClick,
        modifier =
            Modifier
                .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                .testTag("folder.open.$path")
    ) {
        Icon(imageVector = MemryIcons.arrowForward, contentDescription = openLabel, tint = Tokens.Text.tertiary.color)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Suppress("LongParameterList")
@Composable
fun NoteRowItem(
    note: NoteSummary,
    title: String,
    isPlaceholderTitle: Boolean,
    depth: Int,
    rowStyle: NoteRowStyle,
    detail: NoteRowDetail?,
    canWrite: Boolean,
    onOpen: () -> Unit,
    onLongPress: (() -> Unit)?,
    onSwipeDelete: (() -> Unit)?,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    val dateText =
        remember(note.modifiedAt, note.createdAt, locale, rowStyle) {
            if (rowStyle == NoteRowStyle.DETAILED) {
                NoteRowDetail.formatDate(note.modifiedAt ?: note.createdAt, locale = locale)
            } else {
                ""
            }
        }
    val actionsLabel = stringResource(R.string.notes_more_actions)
    val deleteLabel = stringResource(R.string.notes_action_delete_note)

    val rowContent: @Composable () -> Unit = {
        Box(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.small)
                    .combinedClickable(
                        role = Role.Button,
                        onClick = onOpen,
                        onLongClick = if (canWrite) onLongPress else null
                    )
                    .semantics {
                        if (canWrite) {
                            customActions =
                                noteAccessibilityActions(actionsLabel, deleteLabel, onLongPress, onSwipeDelete)
                        }
                    }
                    .testTag("note.row.${note.id}")
        ) {
            NoteRowLabel(
                title = title,
                isPlaceholderTitle = isPlaceholderTitle,
                emoji = note.emoji,
                iconColor = note.iconColor,
                dateText = dateText,
                style = rowStyle,
                detail = detail,
                depth = depth
            )
        }
    }

    if (canWrite && onSwipeDelete != null) {
        NoteSwipeDeleteContainer(onSwipeDelete = onSwipeDelete, modifier = modifier, content = rowContent)
    } else {
        Box(modifier = modifier.fillMaxWidth()) { rowContent() }
    }
}

private fun noteAccessibilityActions(
    actionsLabel: String,
    deleteLabel: String,
    onLongPress: (() -> Unit)?,
    onSwipeDelete: (() -> Unit)?
): List<CustomAccessibilityAction> = buildList {
    if (onLongPress != null) {
        add(
            CustomAccessibilityAction(actionsLabel) {
                onLongPress()
                true
            }
        )
    }
    if (onSwipeDelete != null) {
        add(
            CustomAccessibilityAction(deleteLabel) {
                onSwipeDelete()
                true
            }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NoteSwipeDeleteContainer(
    onSwipeDelete: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val dismissState = rememberSwipeToDismissBoxState()
    val uiScope = rememberCoroutineScope()
    SwipeToDismissBox(
        state = dismissState,
        modifier = modifier.fillMaxWidth(),
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = true,
        onDismiss = { direction ->
            if (direction == SwipeToDismissBoxValue.EndToStart) {
                onSwipeDelete()
                uiScope.launch { dismissState.reset() }
            }
        },
        backgroundContent = {
            Box(
                modifier =
                    Modifier
                        .fillMaxSize()
                        .background(Tokens.Interaction.destructive.color)
                        .padding(horizontal = Tokens.Space.inset),
                contentAlignment = Alignment.CenterEnd
            ) {
                Icon(
                    imageVector = MemryIcons.delete,
                    contentDescription = stringResource(R.string.notes_action_delete),
                    tint = Tokens.Interaction.actionForeground.color
                )
            }
        }
    ) {
        Box(modifier = Modifier.background(Tokens.Canvas.background.color)) { content() }
    }
}

@Composable
fun EmptyVaultNotice(modifier: Modifier = Modifier) {
    EmptyState(
        icon = MemryIcons.inbox,
        title = stringResource(R.string.notes_empty_title),
        body = stringResource(R.string.notes_empty_body),
        modifier = modifier.testTag("notes.empty")
    )
}

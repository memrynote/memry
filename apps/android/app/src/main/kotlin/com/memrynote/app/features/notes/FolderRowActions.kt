@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.notes

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.EmojiPickerSheet
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.FolderNode
import com.memrynote.app.features.folders.VaultOutline

enum class FolderActionDialog {
    NONE,
    SHEET,
    NEW_SUBFOLDER,
    RENAME,
    MOVE,
    ICON,
    DELETE
}

@Suppress("LongParameterList", "LongMethod")
@Composable
fun FolderRowActionsHost(
    activePath: String?,
    activeTitle: String,
    dialog: FolderActionDialog,
    outline: VaultOutline?,
    canWrite: Boolean,
    onDismiss: () -> Unit,
    onOpenDialog: (FolderActionDialog) -> Unit,
    onOpenFolder: ((String) -> Unit)?,
    onCreateNoteInFolder: (String) -> Unit,
    onCreateSubfolder: (parent: String, name: String) -> Unit,
    onSetExpandedSubtree: ((List<String>, Boolean) -> Unit)?,
    onMoveFolder: (path: String, parent: String?) -> Unit,
    onRenameFolder: (path: String, name: String) -> Unit,
    onSetFolderIcon: (path: String, icon: String?, iconColor: String?) -> Unit,
    onDeleteFolder: (path: String) -> Unit
) {
    val path = activePath ?: return
    val node = outline?.node(path)
    val currentIcon = node?.folder?.icon?.takeIf { it.isNotEmpty() }
    val currentIconColor = node?.folder?.iconColor
    var subfolderDraft by rememberSaveable(path, dialog) { mutableStateOf("") }
    var renameDraft by rememberSaveable(path, dialog) { mutableStateOf(activeTitle) }

    when (dialog) {
        FolderActionDialog.NONE -> Unit

        FolderActionDialog.SHEET -> {
            FolderActionSheet(
                path = path,
                title = activeTitle,
                node = node,
                hasOutline = outline != null,
                canWrite = canWrite,
                onDismiss = onDismiss,
                onOpenFolder = onOpenFolder,
                onNewNote = {
                    onDismiss()
                    onCreateNoteInFolder(path)
                },
                onNewSubfolder = {
                    subfolderDraft = ""
                    onOpenDialog(FolderActionDialog.NEW_SUBFOLDER)
                },
                onSetExpandedSubtree = onSetExpandedSubtree,
                onMove = { onOpenDialog(FolderActionDialog.MOVE) },
                onRename = {
                    renameDraft = activeTitle
                    onOpenDialog(FolderActionDialog.RENAME)
                },
                onPickIcon = { onOpenDialog(FolderActionDialog.ICON) },
                onRemoveIcon = {
                    onDismiss()
                    onSetFolderIcon(path, null, null)
                },
                onDelete = { onOpenDialog(FolderActionDialog.DELETE) }
            )
        }

        FolderActionDialog.NEW_SUBFOLDER -> {
            NewFolderDialog(
                draft = subfolderDraft,
                supportingText = stringResource(R.string.folders_new_inside_place, activeTitle),
                onDraftChange = { subfolderDraft = it },
                onCreate = {
                    val name = subfolderDraft
                    onDismiss()
                    onCreateSubfolder(path, name)
                },
                onDismiss = onDismiss
            )
        }

        FolderActionDialog.RENAME -> {
            FolderRenameDialog(
                draft = renameDraft,
                onDraftChange = { renameDraft = it },
                onSave = {
                    val name = renameDraft
                    onDismiss()
                    onRenameFolder(path, name)
                },
                onDismiss = onDismiss
            )
        }

        FolderActionDialog.MOVE -> {
            if (outline != null) {
                val parent = path.substringBeforeLast('/', missingDelimiterValue = "").ifEmpty { null }
                val excluded = node?.subtreePaths?.toSet() ?: setOf(path)
                MoveDestinationSheet(
                    title = stringResource(R.string.folders_action_move_to),
                    outline = outline,
                    excluded = excluded,
                    current = parent,
                    onSelect = { dest -> onMoveFolder(path, dest) },
                    onDismiss = onDismiss
                )
            }
        }

        FolderActionDialog.ICON -> {
            EmojiPickerSheet(
                current = currentIcon,
                currentColor = currentIconColor,
                onSelect = { chosen, chosenColor ->
                    onDismiss()
                    onSetFolderIcon(path, chosen, chosenColor)
                },
                onDismiss = onDismiss
            )
        }

        FolderActionDialog.DELETE -> {
            FolderDeleteDialog(
                title = activeTitle,
                noteCount = node?.subtreeNotes?.size ?: 0,
                onConfirm = {
                    onDismiss()
                    onDeleteFolder(path)
                },
                onDismiss = onDismiss
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
private fun FolderActionSheet(
    path: String,
    title: String,
    node: FolderNode?,
    hasOutline: Boolean,
    canWrite: Boolean,
    onDismiss: () -> Unit,
    onOpenFolder: ((String) -> Unit)?,
    onNewNote: () -> Unit,
    onNewSubfolder: () -> Unit,
    onSetExpandedSubtree: ((List<String>, Boolean) -> Unit)?,
    onMove: () -> Unit,
    onRename: () -> Unit,
    onPickIcon: () -> Unit,
    onRemoveIcon: () -> Unit,
    onDelete: () -> Unit
) {
    val hasSubfolders = node?.children?.isNotEmpty() == true
    val hasIcon = !node?.folder?.icon.isNullOrEmpty()
    val subtreePaths = node?.subtreePaths.orEmpty()

    MemrySheet(
        onDismissRequest = onDismiss,
        title = title,
        modifier = Modifier.testTag("notes.folderActionSheet")
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            if (onOpenFolder != null) {
                ActionSheetItem(
                    label = stringResource(R.string.notes_action_open_folder),
                    icon = MemryIcons.arrowForward,
                    tag = "folder.action.open",
                    onClick = {
                        onDismiss()
                        onOpenFolder(path)
                    }
                )
            }
            if (canWrite) {
                if (onOpenFolder != null) HorizontalDivider(color = Tokens.Line.border.color)
                ActionSheetItem(
                    label = stringResource(R.string.notes_create_new_note),
                    icon = MemryIcons.edit,
                    tag = "folder.action.newNote",
                    onClick = onNewNote
                )
                ActionSheetItem(
                    label = stringResource(R.string.notes_create_new_folder),
                    icon = MemryIcons.createNewFolder,
                    tag = "folder.action.newFolder",
                    onClick = onNewSubfolder
                )
            }
            if (hasSubfolders && onSetExpandedSubtree != null) {
                HorizontalDivider(color = Tokens.Line.border.color)
                ActionSheetItem(
                    label = stringResource(R.string.folders_action_expand_subfolders),
                    icon = MemryIcons.unfoldMore,
                    tag = "folder.action.expandSubfolders",
                    onClick = {
                        onDismiss()
                        onSetExpandedSubtree(subtreePaths, true)
                    }
                )
                ActionSheetItem(
                    label = stringResource(R.string.folders_action_collapse_subfolders),
                    icon = MemryIcons.unfoldLess,
                    tag = "folder.action.collapseSubfolders",
                    onClick = {
                        onDismiss()
                        onSetExpandedSubtree(subtreePaths, false)
                    }
                )
            }
            if (canWrite) {
                HorizontalDivider(color = Tokens.Line.border.color)
                if (hasOutline) {
                    ActionSheetItem(
                        label = stringResource(R.string.folders_action_move_to),
                        icon = MemryIcons.moveToFolder,
                        tag = "folder.action.move",
                        onClick = onMove
                    )
                }
                ActionSheetItem(
                    label = stringResource(R.string.notes_action_rename),
                    icon = MemryIcons.edit,
                    tag = "folder.action.rename",
                    onClick = onRename
                )
                HorizontalDivider(color = Tokens.Line.border.color)
                ActionSheetItem(
                    label = stringResource(R.string.notes_action_set_icon),
                    icon = MemryIcons.emojiPeople,
                    tag = "folder.action.setIcon",
                    onClick = onPickIcon
                )
                if (hasIcon) {
                    ActionSheetItem(
                        label = stringResource(R.string.notes_action_remove_icon),
                        icon = MemryIcons.close,
                        tag = "folder.action.removeIcon",
                        onClick = onRemoveIcon
                    )
                }
                HorizontalDivider(color = Tokens.Line.border.color)
                ActionSheetItem(
                    label = stringResource(R.string.folders_action_delete),
                    icon = MemryIcons.delete,
                    tag = "folder.action.delete",
                    destructive = true,
                    onClick = onDelete
                )
            }
        }
    }
}

@Composable
private fun FolderRenameDialog(
    draft: String,
    onDraftChange: (String) -> Unit,
    onSave: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.folders_rename_dialog_title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            MemryTextField(
                value = draft,
                onValueChange = onDraftChange,
                label = stringResource(R.string.folders_name_field_label),
                modifier = Modifier.testTag("folder.rename.field")
            )
        },
        confirmButton = {
            TextButton(onClick = onSave, modifier = Modifier.testTag("folder.rename.save")) {
                Text(text = stringResource(R.string.notes_dialog_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("folder.rename.cancel")) {
                Text(text = stringResource(R.string.notes_dialog_cancel))
            }
        }
    )
}

@Composable
private fun FolderDeleteDialog(title: String, noteCount: Int, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val message =
        if (noteCount == 0) {
            stringResource(R.string.folders_delete_empty_message)
        } else {
            pluralStringResource(R.plurals.folders_delete_notes_message, noteCount, noteCount)
        }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.folders_delete_dialog_title, title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            Text(
                text = message,
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        },
        confirmButton = {
            TextButton(onClick = onConfirm, modifier = Modifier.testTag("folder.delete.confirm")) {
                Text(
                    text = stringResource(R.string.folders_action_delete),
                    color = Tokens.Interaction.destructive.color
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("folder.delete.keep")) {
                Text(text = stringResource(R.string.notes_dialog_keep))
            }
        }
    )
}

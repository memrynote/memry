@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.notes

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.EmojiPickerSheet
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.core.NoteSummary

enum class NoteActionDialog {
    NONE,
    SHEET,
    RENAME,
    MOVE,
    ICON,
    DELETE
}

@Suppress("LongParameterList", "LongMethod")
@Composable
fun NoteRowActionsHost(
    activeNote: NoteSummary?,
    dialog: NoteActionDialog,
    outline: VaultOutline?,
    canSetIcon: Boolean,
    onDismiss: () -> Unit,
    onOpenDialog: (NoteActionDialog) -> Unit,
    onRename: (id: String, title: String) -> Unit,
    onMove: (id: String, folderPath: String?) -> Unit,
    onSetIcon: (id: String, icon: String?, iconColor: String?) -> Unit,
    onShare: (id: String, context: Context) -> Unit,
    onDelete: (id: String) -> Unit
) {
    val note = activeNote ?: return
    val context = LocalContext.current
    var renameDraft by rememberSaveable(note.id, dialog) { mutableStateOf(note.title) }

    when (dialog) {
        NoteActionDialog.NONE -> Unit

        NoteActionDialog.SHEET ->
            NoteActionSheet(
                note = note,
                hasOutline = outline != null,
                canSetIcon = canSetIcon,
                onDismiss = onDismiss,
                onRename = {
                    renameDraft = note.title
                    onOpenDialog(NoteActionDialog.RENAME)
                },
                onMove = { onOpenDialog(NoteActionDialog.MOVE) },
                onPickIcon = { onOpenDialog(NoteActionDialog.ICON) },
                onRemoveIcon = {
                    onDismiss()
                    onSetIcon(note.id, null, null)
                },
                onShare = {
                    onDismiss()
                    onShare(note.id, context)
                },
                onDelete = { onOpenDialog(NoteActionDialog.DELETE) }
            )

        NoteActionDialog.RENAME ->
            NoteRenameDialog(
                draft = renameDraft,
                onDraftChange = { renameDraft = it },
                onSave = {
                    val next = renameDraft
                    onDismiss()
                    onRename(note.id, next)
                },
                onDismiss = onDismiss
            )

        NoteActionDialog.MOVE ->
            outline?.let {
                MoveDestinationSheet(
                    title = stringResource(R.string.notes_action_move_to_folder),
                    outline = it,
                    excluded = emptySet(),
                    current = note.folderPath,
                    onSelect = { dest -> onMove(note.id, dest) },
                    onDismiss = onDismiss
                )
            }

        NoteActionDialog.ICON ->
            EmojiPickerSheet(
                current = note.emoji,
                currentColor = note.iconColor,
                onSelect = { chosen, chosenColor ->
                    onDismiss()
                    onSetIcon(note.id, chosen, chosenColor)
                },
                onDismiss = onDismiss
            )

        NoteActionDialog.DELETE ->
            NoteDeleteDialog(
                onConfirm = {
                    onDismiss()
                    onDelete(note.id)
                },
                onDismiss = onDismiss
            )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
private fun NoteActionSheet(
    note: NoteSummary,
    hasOutline: Boolean,
    canSetIcon: Boolean,
    onDismiss: () -> Unit,
    onRename: () -> Unit,
    onMove: () -> Unit,
    onPickIcon: () -> Unit,
    onRemoveIcon: () -> Unit,
    onShare: () -> Unit,
    onDelete: () -> Unit
) {
    val sheetTitle = note.title.ifEmpty { stringResource(R.string.notes_untitled) }
    MemrySheet(
        onDismissRequest = onDismiss,
        title = sheetTitle,
        modifier = Modifier.testTag("notes.noteActionSheet")
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            ActionSheetItem(
                label = stringResource(R.string.notes_action_rename),
                icon = MemryIcons.edit,
                tag = "notes.action.rename",
                onClick = onRename
            )
            if (hasOutline) {
                ActionSheetItem(
                    label = stringResource(R.string.notes_action_move_to_folder),
                    icon = MemryIcons.moveToFolder,
                    tag = "notes.action.move",
                    onClick = onMove
                )
            }
            if (canSetIcon) {
                HorizontalDivider(color = Tokens.Line.border.color)
                ActionSheetItem(
                    label = stringResource(R.string.notes_action_set_icon),
                    icon = MemryIcons.emojiPeople,
                    tag = "notes.action.setIcon",
                    onClick = onPickIcon
                )
                if (!note.emoji.isNullOrEmpty()) {
                    ActionSheetItem(
                        label = stringResource(R.string.notes_action_remove_icon),
                        icon = MemryIcons.close,
                        tag = "notes.action.removeIcon",
                        onClick = onRemoveIcon
                    )
                }
            }
            HorizontalDivider(color = Tokens.Line.border.color)
            ActionSheetItem(
                label = stringResource(R.string.notes_action_share_copy),
                icon = MemryIcons.share,
                tag = "notes.action.share",
                onClick = onShare
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            ActionSheetItem(
                label = stringResource(R.string.notes_action_delete_note),
                icon = MemryIcons.delete,
                tag = "notes.action.delete",
                destructive = true,
                onClick = onDelete
            )
        }
    }
}

@Composable
internal fun ActionSheetItem(
    label: String,
    icon: ImageVector,
    tag: String,
    onClick: () -> Unit,
    destructive: Boolean = false
) {
    val tint = if (destructive) Tokens.Interaction.destructive.color else Tokens.Text.primary.color
    val iconTint = if (destructive) Tokens.Interaction.destructive.color else Tokens.Text.secondary.color
    ListItem(
        headlineContent = {
            Text(
                text = label,
                style = Tokens.Typography.body.style,
                color = tint
            )
        },
        leadingContent = {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = iconTint
            )
        },
        colors = ListItemDefaults.colors(containerColor = Tokens.Canvas.background.color),
        modifier =
            Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick)
                .testTag(tag)
    )
}

@Composable
private fun NoteRenameDialog(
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
                text = stringResource(R.string.notes_rename_dialog_title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            MemryTextField(
                value = draft,
                onValueChange = onDraftChange,
                label = stringResource(R.string.notes_rename_field_label),
                supportingText = stringResource(R.string.notes_rename_dialog_message),
                modifier = Modifier.testTag("notes.rename.field")
            )
        },
        confirmButton = {
            TextButton(onClick = onSave, modifier = Modifier.testTag("notes.rename.save")) {
                Text(text = stringResource(R.string.notes_dialog_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("notes.rename.cancel")) {
                Text(text = stringResource(R.string.notes_dialog_cancel))
            }
        }
    )
}

@Composable
private fun NoteDeleteDialog(onConfirm: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.notes_delete_dialog_title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            Text(
                text = stringResource(R.string.notes_delete_dialog_message),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        },
        confirmButton = {
            TextButton(onClick = onConfirm, modifier = Modifier.testTag("notes.delete.confirm")) {
                Text(
                    text = stringResource(R.string.notes_action_delete),
                    color = Tokens.Interaction.destructive.color
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("notes.delete.keep")) {
                Text(text = stringResource(R.string.notes_dialog_keep))
            }
        }
    )
}

@Composable
fun WriteFailureDialog(error: UserFacingError?, onDismiss: () -> Unit) {
    val active = error ?: return
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = active.title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text =
            active.guidance?.let { guidance ->
                {
                    Text(
                        text = guidance,
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            },
        confirmButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("notes.writeFailure.ok")) {
                Text(text = stringResource(R.string.notes_dialog_ok))
            }
        }
    )
}

fun shareNoteExport(context: Context, export: NoteExport) {
    val send =
        Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, export.contents)
            if (export.title.isNotEmpty()) {
                putExtra(Intent.EXTRA_TITLE, export.title)
            }
        }
    val chooser =
        Intent.createChooser(send, null).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    context.startActivity(chooser)
}

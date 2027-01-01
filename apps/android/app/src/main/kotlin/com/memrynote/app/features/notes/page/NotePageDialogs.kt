package com.memrynote.app.features.notes.page

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.EmojiPickerSheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.VaultOutline
import com.memrynote.app.features.notes.MoveDestinationSheet

@Suppress("LongParameterList")
@Composable
fun NotePageDialogs(
    renaming: Boolean,
    renameDraft: String,
    onRenameDraftChange: (String) -> Unit,
    onDismissRename: () -> Unit,
    onConfirmRename: () -> Unit,
    confirmingDelete: Boolean,
    onDismissDelete: () -> Unit,
    onConfirmDelete: () -> Unit,
    moving: Boolean,
    currentFolderPath: String?,
    moveOutline: VaultOutline?,
    onEnsureMoveOutline: () -> Unit,
    onSelectMoveFolder: (String?) -> Unit,
    onDismissMove: () -> Unit,
    choosingIcon: Boolean,
    currentIcon: String?,
    currentIconColor: String?,
    onSelectIcon: (String?, String?) -> Unit,
    onDismissIcon: () -> Unit,
    actionFailure: UserFacingError?,
    onDismissFailure: () -> Unit,
    brokenLinkTitle: String?,
    onDismissBrokenLink: () -> Unit
) {
    if (renaming) {
        RenameNotePageDialog(
            draft = renameDraft,
            onDraftChange = onRenameDraftChange,
            onDismiss = onDismissRename,
            onConfirm = onConfirmRename
        )
    }

    if (confirmingDelete) {
        DeleteNotePageDialog(
            onDismiss = onDismissDelete,
            onConfirm = onConfirmDelete
        )
    }

    if (moving) {
        LaunchedEffect(Unit) { onEnsureMoveOutline() }
        if (moveOutline != null) {
            MoveDestinationSheet(
                title = stringResource(R.string.notes_action_move_to_folder),
                outline = moveOutline,
                excluded = emptySet(),
                current = currentFolderPath,
                onSelect = onSelectMoveFolder,
                onDismiss = onDismissMove
            )
        }
    }

    if (choosingIcon) {
        EmojiPickerSheet(
            current = currentIcon,
            currentColor = currentIconColor,
            onSelect = onSelectIcon,
            onDismiss = onDismissIcon
        )
    }

    if (actionFailure != null) {
        ActionFailureDialog(error = actionFailure, onDismiss = onDismissFailure)
    }

    if (brokenLinkTitle != null) {
        BrokenLinkDialog(title = brokenLinkTitle, onDismiss = onDismissBrokenLink)
    }
}

@Composable
internal fun ActionFailureDialog(error: UserFacingError, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = error.title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text =
            error.guidance?.let { guidance ->
                {
                    Text(
                        text = guidance,
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            },
        confirmButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("note.actionFailure.ok")) {
                Text(text = stringResource(R.string.notes_dialog_ok))
            }
        }
    )
}

@Composable
private fun BrokenLinkDialog(title: String, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.notes_broken_link_title, title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            Text(
                text = stringResource(R.string.notes_broken_link_body),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        },
        confirmButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("note.brokenLink.ok")) {
                Text(text = stringResource(R.string.notes_dialog_ok))
            }
        }
    )
}

@Composable
private fun RenameNotePageDialog(
    draft: String,
    onDraftChange: (String) -> Unit,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.notes_page_rename_title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraftChange,
                singleLine = true,
                label = { Text(text = stringResource(R.string.notes_rename_field_label)) },
                colors =
                    OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Tokens.Line.focus.color,
                        unfocusedBorderColor = Tokens.Line.border.color,
                        focusedTextColor = Tokens.Text.primary.color,
                        unfocusedTextColor = Tokens.Text.primary.color,
                        cursorColor = Tokens.Text.primary.color
                    ),
                modifier = Modifier.fillMaxWidth().testTag("note.rename.field")
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("note.rename.cancel")) {
                Text(text = stringResource(R.string.notes_dialog_cancel))
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm, modifier = Modifier.testTag("note.rename.confirm")) {
                Text(text = stringResource(R.string.notes_action_rename))
            }
        }
    )
}

@Composable
private fun DeleteNotePageDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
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
                text = stringResource(R.string.notes_page_delete_body),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.secondary.color
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("note.delete.cancel")) {
                Text(text = stringResource(R.string.notes_dialog_cancel))
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm, modifier = Modifier.testTag("note.delete.confirm")) {
                Text(
                    text = stringResource(R.string.notes_action_delete),
                    color = Tokens.Interaction.destructive.color
                )
            }
        }
    )
}

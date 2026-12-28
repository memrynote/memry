@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.notes.tags

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardCapitalization
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.settings.tags.TagMergeSheet
import com.memrynote.app.features.settings.tags.TagStyleSheet
import com.memrynote.core.TagItem

internal enum class TagDialog {
    NONE,
    RENAME,
    STYLE,
    MERGE,
    DELETE
}

@Suppress("LongMethod")
@Composable
internal fun TagActionsMenu(onRename: () -> Unit, onStyle: () -> Unit, onMerge: () -> Unit, onDelete: () -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("tag.actionsMenu")
        ) {
            Icon(
                imageVector = MemryIcons.tag,
                contentDescription = stringResource(R.string.tags_actions_title),
                tint = Tokens.Text.primary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.surface.color
        ) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.notes_action_rename), style = Tokens.Typography.body.style) },
                leadingIcon = { Icon(MemryIcons.edit, contentDescription = null) },
                onClick = {
                    expanded = false
                    onRename()
                },
                modifier = Modifier.testTag("tag.action.rename")
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tags_action_style), style = Tokens.Typography.body.style) },
                leadingIcon = { Icon(MemryIcons.palette, contentDescription = null) },
                onClick = {
                    expanded = false
                    onStyle()
                },
                modifier = Modifier.testTag("tag.action.style")
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.tags_action_merge), style = Tokens.Typography.body.style) },
                leadingIcon = { Icon(MemryIcons.merge, contentDescription = null) },
                onClick = {
                    expanded = false
                    onMerge()
                },
                modifier = Modifier.testTag("tag.action.merge")
            )
            DropdownMenuItem(
                text = {
                    Text(
                        text = stringResource(R.string.notes_action_delete),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Interaction.destructive.color
                    )
                },
                leadingIcon = {
                    Icon(
                        MemryIcons.delete,
                        contentDescription = null,
                        tint = Tokens.Interaction.destructive.color
                    )
                },
                onClick = {
                    expanded = false
                    onDelete()
                },
                modifier = Modifier.testTag("tag.action.delete")
            )
        }
    }
}

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun TaggedNotesDialogs(
    dialog: TagDialog,
    currentTag: String,
    currentItem: TagItem?,
    allTags: List<TagItem>,
    itemCount: Int,
    renameDraft: String,
    onRenameDraftChange: (String) -> Unit,
    onDismiss: () -> Unit,
    onConfirmRename: () -> Unit,
    onSaveStyle: (TagItem, String?, String?) -> Unit,
    onConfirmMerge: (String, String) -> Unit,
    onConfirmDelete: () -> Unit
) {
    when (dialog) {
        TagDialog.NONE -> Unit

        TagDialog.RENAME -> {
            AlertDialog(
                onDismissRequest = onDismiss,
                containerColor = Tokens.Canvas.background.color,
                title = {
                    Text(
                        text = stringResource(R.string.tags_rename_title, currentTag),
                        style = Tokens.Typography.heading.style
                    )
                },
                text = {
                    MemryTextField(
                        value = renameDraft,
                        onValueChange = onRenameDraftChange,
                        label = stringResource(R.string.tags_rename_field_label),
                        supportingText = pluralStringResource(R.plurals.tags_rename_message, itemCount, itemCount),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None),
                        modifier = Modifier.testTag("tag.rename.field")
                    )
                },
                confirmButton = {
                    TextButton(onClick = onConfirmRename, modifier = Modifier.testTag("tag.rename.confirm")) {
                        Text(text = stringResource(R.string.notes_action_rename))
                    }
                },
                dismissButton = {
                    TextButton(onClick = onDismiss) {
                        Text(text = stringResource(R.string.notes_dialog_cancel))
                    }
                }
            )
        }

        TagDialog.STYLE -> {
            if (currentItem != null) {
                TagStyleSheet(
                    tag = currentItem,
                    onSave = { color, icon -> onSaveStyle(currentItem, color, icon) },
                    onDismiss = onDismiss
                )
            }
        }

        TagDialog.MERGE -> {
            if (currentItem != null) {
                TagMergeSheet(
                    source = currentItem,
                    count = itemCount,
                    tags = allTags.filter { it.name != currentItem.name },
                    onMerge = { target -> onConfirmMerge(currentItem.name, target) },
                    onDismiss = onDismiss
                )
            }
        }

        TagDialog.DELETE -> {
            AlertDialog(
                onDismissRequest = onDismiss,
                containerColor = Tokens.Canvas.background.color,
                title = {
                    Text(
                        text = stringResource(R.string.tags_delete_title, currentTag),
                        style = Tokens.Typography.heading.style
                    )
                },
                text = {
                    Text(
                        text = pluralStringResource(R.plurals.tags_delete_message, itemCount, itemCount),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.secondary.color
                    )
                },
                confirmButton = {
                    TextButton(onClick = onConfirmDelete, modifier = Modifier.testTag("tag.delete.confirm")) {
                        Text(
                            text = stringResource(R.string.tags_delete_confirm),
                            color = Tokens.Interaction.destructive.color
                        )
                    }
                },
                dismissButton = {
                    TextButton(onClick = onDismiss) {
                        Text(text = stringResource(R.string.notes_dialog_cancel))
                    }
                }
            )
        }
    }
}

package com.memrynote.app.features.notes

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemryTextField
import com.memrynote.app.design.Tokens

@Composable
fun NotesViewOptionsMenu(
    sort: BrowseSort,
    rowStyle: NoteRowStyle,
    onSelectSort: (BrowseSort) -> Unit,
    onSelectRowStyle: (NoteRowStyle) -> Unit,
    modifier: Modifier = Modifier
) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("notes.viewMenu")
        ) {
            Icon(
                imageVector = MemryIcons.sort,
                contentDescription = stringResource(R.string.notes_sort_by),
                tint = Tokens.Text.primary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.surface.color
        ) {
            NotesViewMenuSection(
                header = stringResource(R.string.notes_sort_folders_caption),
                options = BrowseSort.entries,
                selected = sort,
                label = { stringResource(it.labelRes) },
                tag = { "notes.sort.${it.raw}" },
                onSelect = {
                    expanded = false
                    onSelectSort(it)
                }
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            NotesViewMenuSection(
                header = stringResource(R.string.notes_row_style_header),
                options = NoteRowStyle.entries,
                selected = rowStyle,
                label = { stringResource(it.labelRes) },
                tag = { "notes.rowStyle.${it.raw}" },
                onSelect = {
                    expanded = false
                    onSelectRowStyle(it)
                }
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun <T> NotesViewMenuSection(
    header: String,
    options: List<T>,
    selected: T,
    label: @Composable (T) -> String,
    tag: (T) -> String,
    onSelect: (T) -> Unit
) {
    Text(
        text = header,
        style = Tokens.Typography.caption.style,
        color = Tokens.Text.secondary.color,
        modifier = Modifier.padding(horizontal = Tokens.Space.inset, vertical = Tokens.Space.small)
    )
    for (option in options) {
        DropdownMenuItem(
            text = {
                Text(text = label(option), style = Tokens.Typography.body.style, color = Tokens.Text.primary.color)
            },
            leadingIcon = { RadioButton(selected = option == selected, onClick = null) },
            onClick = { onSelect(option) },
            modifier = Modifier.testTag(tag(option))
        )
    }
}

@Composable
fun NotesMoreMenu(onNewFolder: () -> Unit, onFromTemplate: (() -> Unit)?, modifier: Modifier = Modifier) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("notes.moreMenu")
        ) {
            Icon(
                imageVector = MemryIcons.moreVert,
                contentDescription = stringResource(R.string.notes_more_actions),
                tint = Tokens.Text.primary.color
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = Tokens.Canvas.surface.color
        ) {
            NotesMoreMenuItem(
                label = stringResource(R.string.notes_create_new_folder),
                icon = MemryIcons.createNewFolder,
                tag = "notes.create.folder",
                onClick = {
                    expanded = false
                    onNewFolder()
                }
            )
            if (onFromTemplate != null) {
                NotesMoreMenuItem(
                    label = stringResource(R.string.notes_create_from_template),
                    icon = MemryIcons.notes,
                    tag = "notes.create.template",
                    onClick = {
                        expanded = false
                        onFromTemplate()
                    }
                )
            }
        }
    }
}

@Composable
private fun NotesMoreMenuItem(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tag: String,
    onClick: () -> Unit
) {
    DropdownMenuItem(
        text = { Text(text = label, style = Tokens.Typography.body.style, color = Tokens.Text.primary.color) },
        leadingIcon = { Icon(imageVector = icon, contentDescription = null, tint = Tokens.Text.secondary.color) },
        onClick = onClick,
        modifier = Modifier.testTag(tag)
    )
}

@Composable
fun NewFolderDialog(
    draft: String,
    supportingText: String,
    onDraftChange: (String) -> Unit,
    onCreate: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.notes_create_new_folder),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = {
            MemryTextField(
                value = draft,
                onValueChange = onDraftChange,
                label = stringResource(R.string.folders_name_field_label),
                supportingText = supportingText,
                modifier = Modifier.testTag("notes.newFolder.field")
            )
        },
        confirmButton = {
            TextButton(onClick = onCreate, modifier = Modifier.testTag("notes.newFolder.create")) {
                Text(text = stringResource(R.string.notes_dialog_create))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("notes.newFolder.cancel")) {
                Text(text = stringResource(R.string.notes_dialog_cancel))
            }
        }
    )
}

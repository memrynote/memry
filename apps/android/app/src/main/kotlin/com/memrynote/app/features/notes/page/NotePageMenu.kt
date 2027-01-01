@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.notes.page

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens

data class NotePageMenuCallbacks(
    val onFind: () -> Unit,
    val onToggleFavorite: (() -> Unit)?,
    val onRename: (() -> Unit)?,
    val onDuplicate: (() -> Unit)?,
    val onMove: (() -> Unit)?,
    val onChangeIcon: (() -> Unit)?,
    val onToggleFullWidth: (() -> Unit)?,
    val onShare: () -> Unit,
    val onExport: () -> Unit,
    val onCopyPath: () -> Unit,
    val onDelete: (() -> Unit)?
)

@Suppress("LongParameterList", "LongMethod")
@Composable
fun NotePageMenuButton(
    store: NotePageStore,
    slots: NotePageSlots,
    isFavorite: Boolean,
    isFullWidth: Boolean,
    hasFolderPath: Boolean,
    overCover: Boolean,
    callbacks: NotePageMenuCallbacks,
    modifier: Modifier = Modifier
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val dismiss = { expanded = false }
    val a11y = stringResource(R.string.notes_more_actions_note)
    val buttonModifier =
        modifier
            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
            .testTag("note.moreButton")

    Box {
        if (overCover) {
            FilledTonalIconButton(
                onClick = { expanded = true },
                modifier = buttonModifier,
                colors =
                    IconButtonDefaults.filledTonalIconButtonColors(
                        containerColor = Tokens.Canvas.surface.color.copy(alpha = COVER_BUTTON_ALPHA),
                        contentColor = Tokens.Text.primary.color
                    )
            ) {
                Icon(imageVector = MemryIcons.moreVert, contentDescription = a11y)
            }
        } else {
            IconButton(onClick = { expanded = true }, modifier = buttonModifier) {
                Icon(
                    imageVector = MemryIcons.moreVert,
                    contentDescription = a11y,
                    tint = Tokens.Text.primary.color
                )
            }
        }

        DropdownMenu(
            expanded = expanded,
            onDismissRequest = dismiss,
            containerColor = Tokens.Canvas.background.color,
            modifier = Modifier.testTag("note.moreMenu")
        ) {
            NoteMenuTopEntries(store, slots, callbacks, dismiss)
            NoteMenuOrganiseEntries(store, slots, isFavorite, callbacks, dismiss)
            NoteMenuAppearanceEntries(store, slots, isFullWidth, callbacks, dismiss)
            NoteMenuExportAndDeleteEntries(hasFolderPath, callbacks, dismiss)
        }
    }
}

@Composable
private fun NoteMenuTopEntries(
    store: NotePageStore,
    slots: NotePageSlots,
    callbacks: NotePageMenuCallbacks,
    dismiss: () -> Unit
) {
    if (slots.menuEditing.isNotEmpty()) {
        for (entry in slots.menuEditing) {
            entry.render(store, dismiss)
        }
        HorizontalDivider(color = Tokens.Line.border.color)
    }
    NoteMenuRow(
        label = stringResource(R.string.notes_menu_find_in_note),
        icon = MemryIcons.search,
        tag = "note.menu.find",
        onClick = {
            dismiss()
            callbacks.onFind()
        }
    )
    for (entry in slots.menuBacklinks) {
        entry.render(store, dismiss)
    }
}

@Composable
private fun NoteMenuOrganiseEntries(
    store: NotePageStore,
    slots: NotePageSlots,
    isFavorite: Boolean,
    callbacks: NotePageMenuCallbacks,
    dismiss: () -> Unit
) {
    val hasOrganise =
        callbacks.onToggleFavorite != null ||
            slots.menuReminder.isNotEmpty() ||
            callbacks.onRename != null ||
            callbacks.onDuplicate != null ||
            callbacks.onMove != null
    if (!hasOrganise) return
    HorizontalDivider(color = Tokens.Line.border.color)
    callbacks.onToggleFavorite?.let { toggleFav ->
        NoteMenuRow(
            label =
                stringResource(
                    if (isFavorite) R.string.notes_menu_remove_favorites else R.string.notes_menu_add_favorites
                ),
            icon = if (isFavorite) MemryIcons.star else MemryIcons.starOutline,
            tag = "note.menu.favorite",
            onClick = {
                dismiss()
                toggleFav()
            }
        )
    }
    for (entry in slots.menuReminder) {
        entry.render(store, dismiss)
    }
    callbacks.onRename?.let { rename ->
        NoteMenuRow(
            label = stringResource(R.string.notes_action_rename),
            icon = MemryIcons.edit,
            tag = "note.menu.rename",
            onClick = {
                dismiss()
                rename()
            }
        )
    }
    callbacks.onDuplicate?.let { duplicate ->
        NoteMenuRow(
            label = stringResource(R.string.notes_menu_duplicate),
            icon = MemryIcons.duplicate,
            tag = "note.menu.duplicate",
            onClick = {
                dismiss()
                duplicate()
            }
        )
    }
    callbacks.onMove?.let { move ->
        NoteMenuRow(
            label = stringResource(R.string.notes_menu_move_to),
            icon = MemryIcons.moveToFolder,
            tag = "note.menu.move",
            onClick = {
                dismiss()
                move()
            }
        )
    }
}

@Composable
private fun NoteMenuAppearanceEntries(
    store: NotePageStore,
    slots: NotePageSlots,
    isFullWidth: Boolean,
    callbacks: NotePageMenuCallbacks,
    dismiss: () -> Unit
) {
    val hasAppearance =
        callbacks.onChangeIcon != null || slots.menuCover.isNotEmpty() || callbacks.onToggleFullWidth != null
    if (!hasAppearance) return
    HorizontalDivider(color = Tokens.Line.border.color)
    callbacks.onChangeIcon?.let { changeIcon ->
        NoteMenuRow(
            label = stringResource(R.string.notes_menu_change_icon),
            icon = MemryIcons.mood,
            tag = "note.menu.changeIcon",
            onClick = {
                dismiss()
                changeIcon()
            }
        )
    }
    for (entry in slots.menuCover) {
        entry.render(store, dismiss)
    }
    callbacks.onToggleFullWidth?.let { toggleWidth ->
        NoteMenuRow(
            label = stringResource(R.string.notes_menu_full_width),
            icon = MemryIcons.widthFull,
            trailingIcon = if (isFullWidth) MemryIcons.check else null,
            tag = "note.more.fullWidth",
            onClick = {
                dismiss()
                toggleWidth()
            }
        )
    }
}

@Composable
private fun NoteMenuExportAndDeleteEntries(
    hasFolderPath: Boolean,
    callbacks: NotePageMenuCallbacks,
    dismiss: () -> Unit
) {
    HorizontalDivider(color = Tokens.Line.border.color)
    NoteMenuRow(
        label = stringResource(R.string.notes_menu_share),
        icon = MemryIcons.share,
        tag = "note.menu.share",
        onClick = {
            dismiss()
            callbacks.onShare()
        }
    )
    NoteMenuRow(
        label = stringResource(R.string.notes_menu_export),
        icon = MemryIcons.fileDownload,
        tag = "note.menu.export",
        onClick = {
            dismiss()
            callbacks.onExport()
        }
    )
    NoteMenuRow(
        label = stringResource(R.string.notes_menu_copy_path),
        icon = MemryIcons.copy,
        enabled = hasFolderPath,
        tag = "note.menu.copyPath",
        onClick = {
            dismiss()
            callbacks.onCopyPath()
        }
    )
    callbacks.onDelete?.let { delete ->
        HorizontalDivider(color = Tokens.Line.border.color)
        NoteMenuRow(
            label = stringResource(R.string.notes_action_delete),
            icon = MemryIcons.delete,
            destructive = true,
            tag = "note.menu.delete",
            onClick = {
                dismiss()
                delete()
            }
        )
    }
}

@Suppress("LongParameterList")
@Composable
internal fun NoteMenuRow(
    label: String,
    icon: ImageVector,
    tag: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    destructive: Boolean = false,
    trailingIcon: ImageVector? = null
) {
    val contentColor =
        when {
            !enabled -> Tokens.Text.tertiary.color
            destructive -> Tokens.Interaction.destructive.color
            else -> Tokens.Text.primary.color
        }
    DropdownMenuItem(
        text = { Text(text = label, style = Tokens.Typography.body.style, color = contentColor) },
        leadingIcon = { Icon(imageVector = icon, contentDescription = null, tint = contentColor) },
        trailingIcon =
            trailingIcon?.let { check ->
                { Icon(imageVector = check, contentDescription = null, tint = Tokens.Text.tint.color) }
            },
        enabled = enabled,
        onClick = onClick,
        modifier = Modifier.testTag(tag)
    )
}

internal const val COVER_BUTTON_ALPHA = 0.88f

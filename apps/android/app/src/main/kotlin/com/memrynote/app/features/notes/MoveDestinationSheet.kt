package com.memrynote.app.features.notes

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.folders.VaultOutline

private const val MAX_DESTINATION_DEPTH = 4
private val DESTINATION_INDENT_STEP = 16.dp

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
fun MoveDestinationSheet(
    title: String,
    outline: VaultOutline,
    excluded: Set<String>,
    current: String?,
    onSelect: (String?) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    val destinations = outline.folderRows.filter { it.path !in excluded && it.path != current }
    MemrySheet(
        onDismissRequest = onDismiss,
        title = title,
        modifier = modifier.testTag("notes.moveSheet")
    ) {
        LazyColumn(modifier = Modifier.fillMaxWidth()) {
            if (current != null) {
                item(key = "__vault_root__") {
                    MoveDestinationRow(
                        label = stringResource(R.string.notes_move_top_of_vault),
                        icon = MemryIcons.inbox,
                        tag = "notes.move.root",
                        indent = 0.dp,
                        onClick = {
                            onSelect(null)
                            onDismiss()
                        }
                    )
                }
            }
            items(items = destinations, key = { it.path }) { folder ->
                val indent = DESTINATION_INDENT_STEP * minOf(folder.depth, MAX_DESTINATION_DEPTH)
                val label = if (folder.isPlaceholderTitle) stringResource(R.string.folders_blank_name) else folder.title
                MoveDestinationRow(
                    label = label,
                    icon = MemryIcons.folder,
                    tag = "notes.move.${folder.path}",
                    indent = indent,
                    onClick = {
                        onSelect(folder.path)
                        onDismiss()
                    }
                )
            }
        }
    }
}

@Composable
private fun MoveDestinationRow(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tag: String,
    indent: androidx.compose.ui.unit.Dp,
    onClick: () -> Unit
) {
    ListItem(
        headlineContent = {
            Text(text = label, style = Tokens.Typography.body.style, color = Tokens.Text.primary.color)
        },
        leadingContent = { Icon(imageVector = icon, contentDescription = null, tint = Tokens.Text.secondary.color) },
        colors = ListItemDefaults.colors(containerColor = Tokens.Canvas.background.color),
        modifier =
            Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick)
                .padding(start = indent)
                .testTag(tag)
    )
}

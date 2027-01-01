@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.memrynote.app.editor.metadata

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.Chip
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.Tokens
import com.memrynote.core.NoteProperty
import com.memrynote.core.NoteSummary

@Composable
internal fun RelationEditor(property: NoteProperty, row: PropertyContext) {
    var open by rememberSaveable { mutableStateOf(false) }
    val name = property.name
    val values = NotePropertyJson.strings(property.valueJson)
    FlowRow(Modifier.semantics { contentDescription = name }, itemVerticalAlignment = Alignment.CenterVertically) {
        for (uri in values) {
            val id = uri.substringAfterLast('/')
            val note = row.notes.find { it.id == id }
            val label = note?.title?.ifEmpty { stringResource(R.string.notes_bookmark_untitled) } ?: id
            LinkChip(name, label, Tokens.Text.tint.color, note) {
                row.model.changeList(name, NotePropertyKind.RELATION, uri, add = false)
            }
        }
        IconButton(onClick = { open = true }) {
            Icon(MemryIcons.add, stringResource(R.string.notes_metadata_relation_add, name))
        }
    }
    if (open) {
        RelationPicker(row.notes, values, { open = false }) {
            open = false
            row.model.changeList(name, NotePropertyKind.RELATION, "memry://note/$it", add = true)
        }
    }
}

@Composable
private fun RelationPicker(
    notes: List<NoteSummary>,
    excluded: List<String>,
    dismiss: () -> Unit,
    select: (String) -> Unit
) {
    var query by rememberSaveable { mutableStateOf("") }
    val results = remember(notes, excluded, query) {
        notes.filter { "memry://note/${it.id}" !in excluded && it.title.contains(query, ignoreCase = true) }
    }
    MemrySheet(
        onDismissRequest = dismiss,
        title = stringResource(R.string.notes_metadata_relation_title),
        skipPartiallyExpanded = true,
        confirm = {
            TextButton(onClick = dismiss) { Text(stringResource(R.string.notes_dialog_cancel)) }
        }
    ) {
        FilterField(
            query,
            { query = it },
            stringResource(R.string.notes_metadata_relation_search),
            Modifier.padding(horizontal = Tokens.Space.screenInline)
        )
        LazyColumn(Modifier.fillMaxWidth()) {
            if (results.isEmpty()) {
                item {
                    Text(
                        stringResource(R.string.notes_search_no_results_title, query),
                        Modifier.padding(Tokens.Space.inset)
                    )
                }
            }
            items(results, key = { it.id }) { note ->
                Row(
                    Modifier.fillMaxWidth().clickable { select(note.id) }.minimumInteractiveComponentSize()
                        .padding(horizontal = Tokens.Space.screenInline),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                ) {
                    StoredIcon(note.emoji, fallback = MemryIcons.article, iconColor = note.iconColor, badge = true)
                    Text(note.title.ifEmpty { stringResource(R.string.notes_bookmark_untitled) })
                }
            }
        }
    }
}

@Composable
private fun LinkChip(name: String, label: String, color: Color, note: NoteSummary? = null, remove: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (note?.emoji != null) StoredIcon(note.emoji, iconColor = note.iconColor, badge = true)
        Chip(label, color, Modifier.weight(1f, fill = false))
        IconButton(onClick = remove) {
            Icon(
                MemryIcons.close,
                stringResource(R.string.notes_metadata_value_remove, label, name),
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

@Composable
internal fun ProjectEditor(property: NoteProperty, row: PropertyContext) {
    var menu by rememberSaveable { mutableStateOf(false) }
    val values = NotePropertyJson.strings(property.valueJson)
    val projects = row.projects.filter { it.archivedAt == null }
    val name = property.name
    FlowRow(itemVerticalAlignment = Alignment.CenterVertically) {
        for (value in values) {
            val project = row.projects.find { it.name.equals(value, true) }
            val color = if (project != null) Tokens.Palette.color(project.color, value) else Tokens.Text.tertiary.color
            LinkChip(name, value, color) {
                row.model.changeList(name, NotePropertyKind.PROJECT, value, add = false)
            }
        }
        Box {
            val label = stringResource(R.string.notes_metadata_project_choose, name)
            TextButton(onClick = { menu = true }, modifier = Modifier.semantics { contentDescription = label }) {
                if (values.isEmpty()) {
                    Text(stringResource(R.string.notes_metadata_project_none))
                } else {
                    Icon(MemryIcons.add, null)
                }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (projects.isEmpty()) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.notes_metadata_projects_none)) },
                        enabled = false,
                        onClick = {}
                    )
                }
                for (project in projects) {
                    DropdownMenuItem(
                        text = { Text(project.name) },
                        trailingIcon = {
                            if (values.any { it.equals(project.name, true) }) Icon(MemryIcons.check, null)
                        },
                        onClick = {
                            menu = false
                            row.model.changeList(name, NotePropertyKind.PROJECT, project.name)
                        }
                    )
                }
            }
        }
    }
}

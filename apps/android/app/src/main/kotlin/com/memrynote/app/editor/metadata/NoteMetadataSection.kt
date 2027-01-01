package com.memrynote.app.editor.metadata

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.StoredIconKind
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.VaultLinkIndex
import com.memrynote.core.NoteMetadata
import com.memrynote.core.TagFieldGroup

@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
internal fun NoteMetadataSection(model: NoteMetadataModel, metadata: NoteMetadata, index: VaultLinkIndex) {
    var tagOpen by rememberSaveable { mutableStateOf(false) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var alias by rememberSaveable { mutableStateOf<String?>(null) }
    var expanded by rememberSaveable { mutableStateOf(true) }
    val kinds by model.kinds.collectAsStateWithLifecycle()
    val projects by model.projects.collectAsStateWithLifecycle()
    val fields = metadata.tagFields.flatMap { it.fields }.map { it.property.name }.toSet()
    val properties = metadata.properties.filterNot { it.name in fields }
    val quiet = metadata.tags.isEmpty() && !tagOpen
    val row = PropertyContext(model, index.notes, projects, kinds)
    val focus = LocalFocusManager.current
    fun openPropertySheet() {
        focus.clearFocus()
        adding = true
    }

    LaunchedEffect(metadata) {
        if (metadata.properties.any { it.name == NotePropertyKind.PROJECT.wire }) model.loadProjects()
    }

    Column(Modifier.fillMaxWidth().testTag("note.meta")) {
        NoteNamesLine(metadata.aliases) { alias = it }
        if (quiet) {
            FlowRow {
                QuickAction(R.string.notes_metadata_quick_tag, R.string.notes_metadata_tag_add) { tagOpen = true }
                if (properties.isEmpty()) {
                    QuickAction(
                        R.string.notes_metadata_quick_property,
                        R.string.notes_metadata_property_add,
                        ::openPropertySheet
                    )
                }
                if (properties.isEmpty() && metadata.aliases.isEmpty()) {
                    QuickAction(R.string.notes_metadata_quick_name, R.string.notes_metadata_name_add) { alias = "" }
                }
            }
        } else {
            NoteTagEditor(metadata.tags, index, tagOpen, { tagOpen = false }, model::tag)
        }
        if (metadata.tagFields.isNotEmpty()) TagFields(metadata.tagFields, row)
        if (properties.isNotEmpty()) {
            SectionHeader(properties.size, expanded, false) { expanded = !expanded }
            if (expanded) PropertyRows(properties, row)
        }
        val showAdd = if (properties.isEmpty()) !quiet else expanded
        if (showAdd) {
            FlowRow {
                QuickAction(
                    R.string.notes_metadata_property_add,
                    R.string.notes_metadata_property_add,
                    ::openPropertySheet
                )
                QuickAction(R.string.notes_metadata_quick_name, R.string.notes_metadata_name_add) { alias = "" }
            }
        } else if (quiet && properties.isEmpty() && metadata.aliases.isNotEmpty()) {
            QuickAction(R.string.notes_metadata_quick_name, R.string.notes_metadata_name_add) { alias = "" }
        }
    }
    alias?.let { name ->
        MetadataNameDialog(name, true, { alias = null }) { typed ->
            alias = null
            model.editName(name.ifEmpty { null }, typed)
        }
    }
    if (adding) {
        AddPropertySheet(
            metadata.properties.any {
                it.name == NotePropertyKind.PROJECT.wire
            },
            { adding = false }
        ) { name, kind ->
            adding = false
            expanded = true
            model.addProperty(name, kind)
        }
    }
}

@Composable
private fun QuickAction(text: Int, description: Int, action: () -> Unit) {
    val label = stringResource(description)
    Row(
        Modifier.clickable(onClick = action).semantics { contentDescription = label }
            .minimumInteractiveComponentSize().padding(end = Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(MemryIcons.add, null, Modifier.size(16.dp), tint = Tokens.Text.tertiary.color)
        Text(stringResource(text), style = Tokens.Typography.caption.style, color = Tokens.Text.tertiary.color)
    }
}

@Composable
private fun SectionHeader(count: Int, expanded: Boolean, fields: Boolean, toggle: () -> Unit) {
    val label =
        stringResource(
            if (fields) R.string.notes_metadata_tag_fields_label else R.string.notes_metadata_properties_label,
            count
        )
    val state = stringResource(if (expanded) R.string.notes_metadata_expanded else R.string.notes_metadata_collapsed)
    Row(
        Modifier.fillMaxWidth().testTag(if (fields) "note.tagFields.toggle" else "note.properties.toggle")
            .clickable(onClick = toggle).minimumInteractiveComponentSize()
            .semantics {
                contentDescription = label
                stateDescription = state
            },
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            if (expanded) MemryIcons.arrowDown else MemryIcons.chevronForward,
            null,
            Modifier.size(18.dp),
            tint = Tokens.Text.secondary.color
        )
        Text(
            stringResource(
                if (fields) R.string.notes_metadata_tag_fields_header else R.string.notes_metadata_properties_header,
                count
            ),
            style = Tokens.Typography.label.style,
            color = Tokens.Text.secondary.color
        )
    }
    if (expanded) HorizontalDivider(color = Tokens.Line.border.color)
}

@Composable
internal fun TagFields(groups: List<TagFieldGroup>, row: PropertyContext) {
    var expanded by rememberSaveable { mutableStateOf(true) }
    SectionHeader(groups.sumOf { it.fields.size }, expanded, true) { expanded = !expanded }
    if (!expanded) return
    for (group in groups) {
        key(group.tag, group.via) {
            val emoji = StoredIconKind.parse(group.icon, LocalContext.current) as? StoredIconKind.Emoji
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight),
                modifier = Modifier.padding(top = Tokens.Space.small)
            ) {
                Text(emoji?.glyph ?: "#", color = Tokens.Palette.color(group.color, group.tag))
                Text(group.tag.replaceFirstChar { it.titlecase() }, style = Tokens.Typography.label.style)
                group.via?.let {
                    Text(
                        stringResource(R.string.notes_metadata_tag_fields_via, it.lowercase()),
                        color = Tokens.Text.tertiary.color,
                        style = Tokens.Typography.caption.style
                    )
                }
            }
            for (field in group.fields) {
                key(field.property.name) { PropertyRow(field.property, row, tagField = true) }
            }
        }
    }
}

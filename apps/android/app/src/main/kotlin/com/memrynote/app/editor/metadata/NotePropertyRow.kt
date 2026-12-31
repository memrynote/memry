@file:Suppress("MatchingDeclarationName")
@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.memrynote.app.editor.metadata

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.ReorderColumn
import com.memrynote.app.design.Tokens
import com.memrynote.core.NoteProperty
import com.memrynote.core.NoteSummary
import com.memrynote.core.ProjectItem

internal data class PropertyContext(
    val model: NoteMetadataModel,
    val notes: List<NoteSummary>,
    val projects: List<ProjectItem>,
    val hints: Map<String, NotePropertyKind>
)

@Composable
internal fun PropertyRows(properties: List<NoteProperty>, row: PropertyContext) {
    val order = properties.map { it.name }
    fun move(from: Int, to: Int) {
        if (from != to) row.model.reorderProperties(PropertyReorder.move(order, from, to))
    }
    if (properties.size == 1) {
        PropertyRow(properties.first(), row)
    } else {
        ReorderColumn(properties, { it.name }, ::move) { index, item, dragging ->
            val actions = mutableListOf<CustomAccessibilityAction>()
            if (index > 0) {
                actions += CustomAccessibilityAction(stringResource(R.string.notes_metadata_move_up, item.name)) {
                    move(index, index - 1)
                    true
                }
            }
            if (index < properties.lastIndex) {
                actions += CustomAccessibilityAction(stringResource(R.string.notes_metadata_move_down, item.name)) {
                    move(index, index + 1)
                    true
                }
            }
            PropertyRow(item, row, moves = actions, handle = { show ->
                Modifier.reorderOnLongPress(show).then(
                    if (dragging) Modifier.background(Tokens.Canvas.surfaceActive.color) else Modifier
                )
            })
        }
    }
}

@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
internal fun PropertyRow(
    property: NoteProperty,
    row: PropertyContext,
    tagField: Boolean = false,
    moves: List<CustomAccessibilityAction> = emptyList(),
    handle: (@Composable (() -> Unit) -> Modifier)? = null
) {
    val name = property.name
    val kind = NotePropertyKind.of(property) ?: row.hints[name] ?: NotePropertyKind.TEXT
    val readOnly = tagField && kind == NotePropertyKind.PROJECT
    var menu by rememberSaveable(name) { mutableStateOf(false) }
    var renaming by rememberSaveable(name) { mutableStateOf(false) }
    val clear = stringResource(R.string.notes_metadata_property_clear, name)
    val rename = stringResource(R.string.notes_metadata_property_rename_hint)
    val wide = LocalDensity.current.fontScale > 1.3f
    val actions = if (readOnly) {
        emptyList()
    } else {
        moves + CustomAccessibilityAction(clear) {
            row.model.clear(name, kind)
            true
        }
    }
    val drag = handle?.invoke { menu = true } ?: Modifier
    val label: @Composable () -> Unit = {
        val click = when {
            readOnly -> Modifier

            handle != null -> Modifier.clickable(onClickLabel = rename) { renaming = true }

            else -> Modifier.combinedClickable(
                onClickLabel = if (tagField) clear else rename,
                onClick = { if (tagField) menu = true else renaming = true },
                onLongClick = { menu = true }
            )
        }
        Row(
            Modifier.then(if (wide) Modifier.fillMaxWidth() else Modifier.width(118.dp))
                .then(click).minimumInteractiveComponentSize().semantics { customActions = actions },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            PropertyIcon(kind)
            Text(
                name,
                color = Tokens.Text.secondary.color,
                style = Tokens.Typography.label.style,
                maxLines = if (wide) Int.MAX_VALUE else 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
    val value: @Composable () -> Unit = {
        if (readOnly) {
            Text(NotePropertyJson.decode(property.valueJson))
        } else {
            PropertyValue(property, kind, row)
        }
    }
    if (wide) {
        Column(Modifier.fillMaxWidth().then(drag)) {
            label()
            value()
        }
    } else {
        Row(Modifier.fillMaxWidth().then(drag), verticalAlignment = Alignment.CenterVertically) {
            label()
            Box(Modifier.weight(1f)) { value() }
        }
    }
    if (menu) {
        MemrySheet(onDismissRequest = { menu = false }, title = name) {
            if (!tagField) {
                TextButton(onClick = {
                    menu = false
                    renaming = true
                }) {
                    Text(stringResource(R.string.notes_metadata_property_rename, name))
                }
            }
            TextButton(onClick = {
                menu = false
                row.model.clear(name, kind)
            }) {
                Text(clear, color = Tokens.Interaction.destructive.color)
            }
        }
    }
    if (renaming) {
        MetadataNameDialog(name, false, { renaming = false }) {
            renaming = false
            row.model.renameProperty(name, it)
        }
    }
}

@Composable
private fun PropertyValue(property: NoteProperty, kind: NotePropertyKind, row: PropertyContext) {
    val options = remember(property.optionsJson) { NotePropertyOption.read(property.optionsJson) }
    when {
        kind == NotePropertyKind.CHECKBOX -> {
            val checked = property.valueJson == "true"
            val state = stringResource(if (checked) R.string.notes_metadata_on else R.string.notes_metadata_off)
            Checkbox(
                checked,
                { row.model.toggleCheck(property.name) },
                modifier = Modifier.semantics {
                    contentDescription = property.name
                    stateDescription = state
                }
            )
        }

        kind == NotePropertyKind.DATE -> PropertyDate(property, row.model)

        kind == NotePropertyKind.RELATION -> RelationEditor(property, row)

        kind == NotePropertyKind.PROJECT -> ProjectEditor(property, row)

        kind.needsDefinition && options.isNotEmpty() -> ChoiceEditor(property, kind, options, row.model)

        else -> PropertyText(property, kind, row.model)
    }
}

@Composable
private fun PropertyIcon(kind: NotePropertyKind) {
    val icon = when (kind) {
        NotePropertyKind.TEXT -> MemryIcons.notes
        NotePropertyKind.NUMBER -> MemryIcons.tag
        NotePropertyKind.URL -> MemryIcons.link
        NotePropertyKind.DATE -> MemryIcons.calendar
        NotePropertyKind.CHECKBOX -> MemryIcons.checkboxChecked
        NotePropertyKind.STATUS -> MemryIcons.checklist
        NotePropertyKind.SELECT -> MemryIcons.list
        NotePropertyKind.MULTISELECT -> MemryIcons.duplicate
        NotePropertyKind.RELATION -> MemryIcons.subdirectoryArrowRight
        NotePropertyKind.PROJECT -> MemryIcons.folder
    }
    Icon(icon, stringResource(kind.display), Modifier.size(18.dp), tint = Tokens.Text.secondary.color)
}

@Composable
internal fun AddPropertySheet(hasProject: Boolean, dismiss: () -> Unit, add: (String, NotePropertyKind) -> Unit) {
    val name = rememberTextFieldState()
    MemrySheet(
        onDismissRequest = dismiss,
        title = stringResource(R.string.notes_metadata_property_add),
        skipPartiallyExpanded = true,
        confirm = {
            TextButton(onClick = dismiss) { Text(stringResource(R.string.notes_dialog_cancel)) }
        }
    ) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = Tokens.Space.screenInline)) {
            OutlinedTextField(
                state = name,
                label = { Text(stringResource(R.string.notes_metadata_property_name)) },
                lineLimits = TextFieldLineLimits.SingleLine,
                modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done)
            )
            Text(
                stringResource(R.string.notes_metadata_add_type),
                Modifier.padding(top = Tokens.Space.medium),
                style = Tokens.Typography.label.style,
                color = Tokens.Text.secondary.color
            )
            for (kind in NotePropertyKind.entries) {
                Row(
                    Modifier.fillMaxWidth().clickable(enabled = kind != NotePropertyKind.PROJECT || !hasProject) {
                        add(name.text.toString(), kind)
                    }.minimumInteractiveComponentSize(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
                ) {
                    PropertyIcon(kind)
                    Text(stringResource(kind.display), style = Tokens.Typography.body.style)
                }
            }
            Text(
                stringResource(R.string.notes_metadata_add_project_footer),
                style = Tokens.Typography.caption.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.padding(bottom = Tokens.Space.medium)
            )
        }
    }
}

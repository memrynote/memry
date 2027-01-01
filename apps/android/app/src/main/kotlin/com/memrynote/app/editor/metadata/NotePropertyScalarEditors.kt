package com.memrynote.app.editor.metadata

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import com.memrynote.app.R
import com.memrynote.app.design.Chip
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.core.NoteProperty
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
internal fun PropertyText(property: NoteProperty, kind: NotePropertyKind, model: NoteMetadataModel) {
    val draft = model.propertyDraft(property, kind)
    val focus = LocalFocusManager.current
    val keyboard = when {
        kind == NotePropertyKind.URL -> KeyboardType.Uri
        kind == NotePropertyKind.NUMBER -> KeyboardType.Decimal
        else -> KeyboardType.Text
    }
    val plain = keyboard == KeyboardType.Text
    val color = if (kind == NotePropertyKind.URL) Tokens.Text.tint.color else Tokens.Text.primary.color
    LaunchedEffect(draft, property.valueJson) { draft.follow(NotePropertyJson.decode(property.valueJson)) }
    DisposableEffect(draft) { onDispose { model.commitProperty(property.name) } }
    BasicTextField(
        state = draft.field,
        lineLimits = TextFieldLineLimits.SingleLine,
        keyboardOptions = KeyboardOptions(
            capitalization = if (plain) KeyboardCapitalization.Sentences else KeyboardCapitalization.None,
            autoCorrectEnabled = plain,
            keyboardType = keyboard,
            imeAction = ImeAction.Done
        ),
        onKeyboardAction = { if (draft.field.composition == null) focus.clearFocus() },
        textStyle = Tokens.Typography.body.style.copy(color = color),
        cursorBrush = SolidColor(Tokens.Text.tint.color),
        modifier = Modifier.fillMaxWidth().minimumInteractiveComponentSize()
            .semantics { contentDescription = property.name }
            .onFocusChanged {
                if (it.isFocused) {
                    draft.focus()
                } else if (draft.focused) {
                    model.commitProperty(property.name)
                }
            },
        decorator = { inner ->
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
                if (draft.text.isEmpty()) EmptyProperty()
                inner()
            }
        }
    )
}

@Composable
internal fun EmptyProperty() {
    Text(
        stringResource(R.string.notes_metadata_empty),
        style = Tokens.Typography.body.style,
        color = Tokens.Text.tertiary.color
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PropertyDate(property: NoteProperty, model: NoteMetadataModel) {
    var open by rememberSaveable { mutableStateOf(false) }
    val value = NotePropertyJson.decode(property.valueJson)
    val day = NotePropertyDate.parse(value)
    val locale = LocalLocale.current.platformLocale
    val label = day?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))
        ?: value.ifEmpty { stringResource(R.string.notes_metadata_empty) }
    TextButton(
        onClick = { open = true },
        modifier = Modifier.semantics {
            contentDescription = property.name
            stateDescription = label
        }
    ) {
        Text(label, color = if (value.isEmpty()) Tokens.Text.tertiary.color else Tokens.Text.primary.color)
    }
    if (open) {
        val initial = (day ?: LocalDate.now()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        val picker = rememberDatePickerState(initialSelectedDateMillis = initial)
        DatePickerDialog(
            onDismissRequest = { open = false },
            confirmButton = {
                TextButton(enabled = picker.selectedDateMillis != null, onClick = {
                    picker.selectedDateMillis?.let {
                        val selected = Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()
                        model.choose(property.name, NotePropertyDate.encode(selected, ZoneId.systemDefault()))
                    }
                    open = false
                }) { Text(stringResource(R.string.design_done)) }
            },
            dismissButton = {
                TextButton(enabled = day != null, onClick = {
                    model.clear(property.name, NotePropertyKind.DATE)
                    open = false
                }) { Text(stringResource(R.string.notes_metadata_clear)) }
            }
        ) {
            DatePicker(state = picker, headline = {
                Text(property.name, Modifier.padding(horizontal = Tokens.Space.inset))
            })
        }
    }
}

@Composable
internal fun ChoiceEditor(
    property: NoteProperty,
    kind: NotePropertyKind,
    options: List<NotePropertyOption>,
    model: NoteMetadataModel
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val multi = kind == NotePropertyKind.MULTISELECT
    val values = if (multi) {
        NotePropertyJson.strings(property.valueJson)
    } else {
        listOf(NotePropertyJson.decode(property.valueJson)).filter { it.isNotEmpty() }
    }
    val label = values.joinToString().ifEmpty { stringResource(R.string.notes_metadata_empty) }
    Box {
        FlowRow(
            Modifier.clickable { open = true }.minimumInteractiveComponentSize().semantics {
                contentDescription = property.name
                stateDescription = label
            },
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
        ) {
            if (values.isEmpty()) EmptyProperty()
            for (value in values) {
                val color = options.find { it.value == value }?.color ?: property.color
                Chip(value, Tokens.Palette.color(color, value))
            }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for (option in options) {
                DropdownMenuItem(
                    text = { Chip(option.value, Tokens.Palette.color(option.color, option.value)) },
                    trailingIcon = { if (option.value in values) Icon(MemryIcons.check, null) },
                    onClick = {
                        if (multi) {
                            model.changeList(property.name, kind, option.value)
                        } else {
                            model.choose(property.name, option.value)
                            open = false
                        }
                    }
                )
            }
        }
    }
}

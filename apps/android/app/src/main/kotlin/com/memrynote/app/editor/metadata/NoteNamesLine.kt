package com.memrynote.app.editor.metadata

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import com.memrynote.app.R
import com.memrynote.app.design.Tokens

@Composable
internal fun NoteNamesLine(names: List<String>, onEdit: ((String) -> Unit)?) {
    if (names.isEmpty()) return
    FlowRow(
        Modifier.fillMaxWidth().testTag("note.names"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        itemVerticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            stringResource(R.string.notes_metadata_names_also),
            style = Tokens.Typography.caption.style,
            color = Tokens.Text.tertiary.color
        )
        names.forEachIndexed { index, name ->
            if (index > 0) Text("·", Modifier.clearAndSetSemantics {}, color = Tokens.Text.tertiary.color)
            val label = stringResource(R.string.notes_metadata_name_edit_label, name)
            val action = if (onEdit == null) {
                Modifier
            } else {
                Modifier.clickable(onClickLabel = label) { onEdit(name) }
                    .minimumInteractiveComponentSize()
            }
            Text(name, action, style = Tokens.Typography.caption.style, color = Tokens.Text.secondary.color)
        }
    }
}

@Composable
internal fun MetadataNameDialog(current: String, alias: Boolean, dismiss: () -> Unit, save: (String) -> Unit) {
    val title = when {
        !alias -> R.string.notes_metadata_property_rename_title
        current.isEmpty() -> R.string.notes_metadata_name_add
        else -> R.string.notes_metadata_name_edit_title
    }
    val field = rememberTextFieldState(current)
    val label =
        stringResource(if (alias) R.string.notes_metadata_name_field_label else R.string.notes_metadata_property_name)
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(stringResource(title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)) {
                OutlinedTextField(
                    state = field,
                    lineLimits = TextFieldLineLimits.SingleLine,
                    label = {
                        Text(
                            stringResource(
                                if (alias) R.string.notes_metadata_name_field else R.string.notes_metadata_property_name
                            )
                        )
                    },
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = label },
                    keyboardOptions = KeyboardOptions(
                        capitalization = if (alias) KeyboardCapitalization.Sentences else KeyboardCapitalization.None,
                        autoCorrectEnabled = alias,
                        imeAction = ImeAction.Done
                    ),
                    onKeyboardAction = { save(field.text.toString()) }
                )
                if (alias) Text(stringResource(R.string.notes_metadata_name_message))
                if (alias && current.isNotEmpty()) {
                    TextButton(onClick = { save("") }) {
                        Text(stringResource(R.string.design_emoji_remove), color = Tokens.Interaction.destructive.color)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { save(field.text.toString()) }) {
                Text(stringResource(if (alias) R.string.notes_dialog_save else R.string.notes_action_rename))
            }
        },
        dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.notes_dialog_cancel)) } }
    )
}

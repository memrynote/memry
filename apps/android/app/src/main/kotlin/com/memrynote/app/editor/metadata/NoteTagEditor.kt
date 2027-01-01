package com.memrynote.app.editor.metadata

import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.Chip
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.VaultLinkIndex

@Composable
internal fun NoteTagEditor(
    tags: List<String>,
    index: VaultLinkIndex,
    opened: Boolean,
    onIdle: () -> Unit,
    onChange: (String, Boolean) -> Unit
) {
    val field = rememberTextFieldState()
    val requester = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    val label = stringResource(R.string.notes_metadata_tag_add)
    val query = field.text.toString()
    fun choose(tag: String) {
        field.clearText()
        onChange(tag, true)
    }

    LaunchedEffect(opened) { if (opened) requester.requestFocus() }
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        itemVerticalAlignment = Alignment.CenterVertically
    ) {
        for (tag in tags) {
            key(tag) { TagChip(tag, index) { onChange(tag, false) } }
        }
        BasicTextField(
            state = field,
            modifier = Modifier.widthIn(min = 106.dp).minimumInteractiveComponentSize().focusRequester(requester)
                .semantics { contentDescription = label }.onFocusChanged {
                    if (focused && !it.isFocused && field.text.isEmpty()) onIdle()
                    focused = it.isFocused
                },
            textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
            cursorBrush = SolidColor(Tokens.Text.tint.color),
            lineLimits = TextFieldLineLimits.SingleLine,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done),
            onKeyboardAction = {
                NoteTagSuggestions.commitTarget(field.text.toString(), index.tagNames)?.let(::choose)
            },
            decorator = { input ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty()) {
                        Text(
                            label,
                            style = Tokens.Typography.caption.style,
                            color = Tokens.Text.tertiary.color
                        )
                    }
                    input()
                }
            }
        )
    }
    if (focused) TagSuggestions(query, index, tags, ::choose)
}

@Composable
private fun TagChip(tag: String, index: VaultLinkIndex, remove: () -> Unit) {
    var menu by rememberSaveable { mutableStateOf(false) }
    val label = stringResource(R.string.notes_metadata_tag_remove, tag)
    Box {
        Chip(
            tag,
            Tokens.Palette.color(index.tagColors[tag.lowercase()], tag),
            Modifier.combinedClickable(onClick = { menu = true }, onLongClick = { menu = true })
                .semantics {
                    customActions = listOf(
                        CustomAccessibilityAction(label) {
                            remove()
                            true
                        }
                    )
                }
                .minimumInteractiveComponentSize()
        )
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(
                text = { Text(label, color = Tokens.Interaction.destructive.color) },
                onClick = {
                    menu = false
                    remove()
                }
            )
        }
    }
}

private const val SUGGESTION_OPACITY = 0.7f

@Composable
private fun TagSuggestions(query: String, index: VaultLinkIndex, tags: List<String>, choose: (String) -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        itemVerticalAlignment = Alignment.CenterVertically
    ) {
        for (tag in NoteTagSuggestions.matching(query, index.tagNames, tags)) {
            val label = stringResource(R.string.notes_metadata_tag_add_named, tag)
            Chip(
                tag,
                Tokens.Palette.color(index.tagColors[tag.lowercase()], tag),
                Modifier.clickable { choose(tag) }.semantics { contentDescription = label }
                    .minimumInteractiveComponentSize().alpha(SUGGESTION_OPACITY)
            )
        }
        NoteTagSuggestions.createCandidate(query, index.tagNames, tags)?.let { tag ->
            val label = stringResource(R.string.notes_metadata_tag_create_label, tag)
            TextButton(onClick = { choose(tag) }, modifier = Modifier.semantics { contentDescription = label }) {
                Text(stringResource(R.string.notes_metadata_tag_create, tag))
            }
        }
    }
}

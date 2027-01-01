package com.memrynote.app.editor.metadata

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.EmojiPickerSheet
import com.memrynote.app.design.StoredIcon
import com.memrynote.app.design.StoredIconKind
import com.memrynote.app.design.Tokens

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun NoteTitleField(
    model: NoteMetadataModel,
    title: String,
    icon: String?,
    iconColor: String?,
    autofocus: Boolean,
    onFocused: () -> Unit,
    ready: Boolean,
    returnToBody: (((Boolean) -> String) -> Unit)?
) {
    val draft = model.title
    val requester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val label = stringResource(R.string.notes_rename_field_label)
    var restoreFocus by rememberSaveable { mutableStateOf(autofocus && title.isEmpty()) }
    LaunchedEffect(title) { draft.follow(title) }
    LaunchedEffect(Unit) {
        if (restoreFocus) {
            requester.requestFocus()
            keyboard?.show()
        }
    }
    DisposableEffect(draft) { onDispose { model.commitTitle() } }
    TitleReturnEffect(model, ready, returnToBody)

    Row(Modifier.fillMaxWidth().testTag("note.header"), verticalAlignment = Alignment.CenterVertically) {
        if (!icon.isNullOrEmpty()) TitleIcon(icon, iconColor, model::setIcon)
        BasicTextField(
            state = draft.field,
            textStyle = Tokens.Typography.screenTitle.style.copy(color = Tokens.Text.primary.color),
            cursorBrush = SolidColor(Tokens.Text.tint.color),
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.Sentences,
                imeAction = ImeAction.Done
            ),
            onKeyboardAction = { model.pressReturn() },
            inputTransformation = titleInput(model, hasReceiver = returnToBody != null),
            modifier = Modifier.weight(1f).minimumInteractiveComponentSize()
                .testTag("note.title").semantics { contentDescription = label }
                .focusRequester(requester)
                .onPreviewKeyEvent { event ->
                    val enter = event.key == Key.Enter || event.key == Key.NumPadEnter
                    if (enter && event.type == KeyEventType.KeyDown) model.pressReturn()
                    enter
                }
                .onFocusChanged {
                    if (it.isFocused) {
                        restoreFocus = true
                        onFocused()
                        draft.focus()
                    } else if (draft.focused) {
                        restoreFocus = false
                        model.commitTitle()
                    }
                },
            decorator = { field ->
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
                    if (draft.text.isEmpty()) {
                        Text(
                            stringResource(R.string.notes_untitled),
                            style = Tokens.Typography.screenTitle.style,
                            color = Tokens.Text.tertiary.color
                        )
                    }
                    field()
                }
            }
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
private fun titleInput(model: NoteMetadataModel, hasReceiver: Boolean) = InputTransformation {
    if (hasReceiver && model.returnPending) return@InputTransformation
    val text = asCharSequence()
    for (i in 0 until changes.changeCount) {
        val edit = changes.getRange(i)
        val newline = (edit.start until edit.end).firstOrNull { text[it] == '\n' || text[it] == '\r' } ?: continue
        val composing = model.title.field.composition != null
        if (!composing) model.pressReturn(text, TextRange(newline, edit.end))
        if (composing || !hasReceiver) {
            val candidate = text.substring(edit.start, edit.end).filterNot { it == '\n' || it == '\r' }
            if (candidate.isEmpty()) revertAllChanges() else replace(edit.start, edit.end, candidate)
        }
        return@InputTransformation
    }
}

@Composable
private fun TitleReturnEffect(
    model: NoteMetadataModel,
    ready: Boolean,
    returnToBody: (((Boolean) -> String) -> Unit)?
) {
    val focus = LocalFocusManager.current
    val pending = model.returnPending
    LaunchedEffect(pending, ready) {
        if (pending) {
            if (returnToBody == null) {
                model.commitTitle()
                focus.clearFocus()
            } else if (ready) {
                returnToBody(model::takeKeys)
            }
        }
    }
}

@Composable
private fun TitleIcon(icon: String, color: String?, choose: (String?, String?) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val name = StoredIconKind.parse(icon, LocalContext.current).accessibilityLabel
    val label = if (name == null) {
        stringResource(R.string.notes_metadata_icon)
    } else {
        stringResource(R.string.notes_metadata_icon_named, name)
    }
    IconButton(onClick = { open = true }, modifier = Modifier.semantics { contentDescription = label }) {
        StoredIcon(value = icon, iconColor = color, badge = true, size = 28.dp)
    }
    if (open) {
        EmojiPickerSheet(
            current = icon,
            currentColor = color,
            onDismiss = { open = false },
            onSelect = { next, nextColor ->
                open = false
                if (next != icon || nextColor != color) choose(next, nextColor)
            }
        )
    }
}

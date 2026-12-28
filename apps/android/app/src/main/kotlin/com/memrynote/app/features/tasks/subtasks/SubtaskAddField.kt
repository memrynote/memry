package com.memrynote.app.features.tasks.subtasks

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.addSubtask
import com.memrynote.core.TaskItem

private val ADD_ICON_SIZE = 18.dp

@Suppress("LongMethod")
@Composable
fun SubtaskAddField(parent: TaskItem, store: TasksStore, modifier: Modifier = Modifier) {
    var editing by remember { mutableStateOf(false) }
    var text by remember { mutableStateOf("") }
    var hasEverFocused by remember { mutableStateOf(false) }
    val focusRequester = remember { FocusRequester() }

    LaunchedEffect(editing) {
        if (editing) {
            hasEverFocused = false
            focusRequester.requestFocus()
        }
    }

    fun submit() {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) {
            editing = false
            return
        }
        val liveParent = store.data.value.items[parent.id] ?: parent
        text = ""
        store.launchAction {
            addSubtask(liveParent, trimmed)
        }
    }

    if (!editing) {
        Row(
            modifier =
                modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button) { editing = true }
                    .padding(horizontal = Tokens.Space.medium)
                    .testTag("tasks.subtask.addButton"),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.add,
                contentDescription = null,
                tint = Tokens.Text.secondary.color,
                modifier = Modifier.size(ADD_ICON_SIZE)
            )
            Text(
                text = stringResource(R.string.tasks_subtask_add_row),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        }
    } else {
        Row(
            modifier =
                modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .padding(horizontal = Tokens.Space.medium),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.add,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color,
                modifier = Modifier.size(ADD_ICON_SIZE)
            )
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (text.isEmpty()) {
                    Text(
                        text = stringResource(R.string.tasks_subtask_add),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.tertiary.color
                    )
                }
                BasicTextField(
                    value = text,
                    onValueChange = { next ->
                        if (next.contains('\n')) {
                            text = next.replace("\n", "")
                            submit()
                        } else {
                            text = next
                        }
                    },
                    singleLine = true,
                    textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
                    cursorBrush = SolidColor(Tokens.Text.tint.color),
                    keyboardOptions =
                        KeyboardOptions(
                            capitalization = KeyboardCapitalization.Sentences,
                            imeAction = ImeAction.Next
                        ),
                    keyboardActions = KeyboardActions(onNext = { submit() }, onDone = { submit() }),
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .focusRequester(focusRequester)
                            .onFocusChanged { state ->
                                if (state.isFocused) {
                                    hasEverFocused = true
                                } else if (hasEverFocused && text.isBlank()) {
                                    editing = false
                                }
                            }
                            .testTag("tasks.subtask.addField")
                )
            }
        }
    }
}

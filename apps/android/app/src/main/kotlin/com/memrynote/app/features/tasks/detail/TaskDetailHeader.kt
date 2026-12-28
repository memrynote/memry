package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import com.memrynote.app.R
import com.memrynote.app.design.DraftCommits
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailRename
import com.memrynote.app.features.tasks.store.requestComplete
import com.memrynote.app.features.tasks.store.rowStatus
import com.memrynote.app.features.tasks.ui.TaskStatusIcon
import com.memrynote.core.TaskItem

@Composable
fun TaskDetailHeader(task: TaskItem, store: TasksStore, modifier: Modifier = Modifier) {
    val haptic = LocalHapticFeedback.current
    val status = store.rowStatus(task)
    val statusColor = status?.color?.let { Tokens.Palette.color(it) }

    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.Top
    ) {
        IconButton(
            onClick = {
                if (!task.isDone) {
                    haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                }
                store.launchAction { requestComplete(task) }
            },
            modifier =
                Modifier
                    .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                    .testTag("tasks.detail.toggle")
        ) {
            TaskStatusIcon(
                statusType = status?.statusType,
                isDone = task.isDone,
                color = statusColor
            )
        }
        TaskDetailTitleField(
            task = task,
            store = store,
            modifier = Modifier.weight(1f).padding(top = Tokens.Space.small)
        )
    }
}

@Suppress("LongMethod")
@Composable
private fun TaskDetailTitleField(task: TaskItem, store: TasksStore, modifier: Modifier = Modifier) {
    val focusManager = LocalFocusManager.current
    val commits = rememberSaveable(task.id, saver = DraftCommits.Saver) { DraftCommits() }
    val textState = rememberSaveable(task.id) { mutableStateOf(task.title) }
    var text by textState
    val latestTask by rememberUpdatedState(task)

    LaunchedEffect(task.id, task.title) {
        text = commits.follow(draft = text, stored = task.title)
    }

    fun commit(explicit: Boolean) {
        val currentText = textState.value
        val draft = commits.take(draft = currentText, explicit = explicit) ?: run {
            if (currentText.isBlank()) {
                text = latestTask.title
            }
            return
        }
        val trimmed = draft.trim()
        if (trimmed.isEmpty()) {
            text = latestTask.title
            return
        }
        val target = latestTask
        store.launchAction {
            val saved = detailRename(target, trimmed)
            if (!saved) {
                val currentStored = data.value.items[target.id]?.title ?: target.title
                commits.onWriteFailed(attempted = draft, stored = currentStored)
            }
        }
    }

    DisposableEffect(task.id) {
        onDispose {
            commit(explicit = false)
        }
    }

    val titleStyle =
        Tokens.Typography.heading.style.copy(
            fontWeight = FontWeight.SemiBold,
            color = if (task.isDone) Tokens.Text.secondary.color else Tokens.Text.primary.color,
            textDecoration = if (task.isDone) TextDecoration.LineThrough else TextDecoration.None
        )

    Box(modifier = modifier, contentAlignment = Alignment.CenterStart) {
        if (text.isEmpty()) {
            Text(
                text = stringResource(R.string.tasks_detail_name_placeholder),
                style = titleStyle,
                color = Tokens.Text.tertiary.color
            )
        }
        BasicTextField(
            value = text,
            onValueChange = { next ->
                commits.begin(text)
                if (next.contains('\n')) {
                    text = next.replace("\n", "")
                    commit(explicit = true)
                    focusManager.clearFocus()
                } else {
                    text = next
                }
            },
            textStyle = titleStyle,
            cursorBrush = SolidColor(Tokens.Text.tint.color),
            keyboardOptions =
                KeyboardOptions(
                    capitalization = KeyboardCapitalization.Sentences,
                    imeAction = ImeAction.Done
                ),
            keyboardActions =
                KeyboardActions(
                    onDone = {
                        commit(explicit = true)
                        focusManager.clearFocus()
                    }
                ),
            modifier =
                Modifier
                    .fillMaxWidth()
                    .onFocusChanged { state ->
                        if (state.isFocused) {
                            commits.begin(text)
                        } else if (commits.editing) {
                            commit(explicit = false)
                        }
                    }
                    .testTag("tasks.detail.title")
        )
    }
}

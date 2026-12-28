package com.memrynote.app.features.tasks.detail

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.design.DraftCommits
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.detailSetDescription
import com.memrynote.core.TaskItem
import kotlinx.coroutines.delay

private const val DESCRIPTION_DEBOUNCE_MS = 500L
private val DESCRIPTION_MIN_EDITOR_HEIGHT = 80.dp

@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskDescriptionSection(task: TaskItem, store: TasksStore, modifier: Modifier = Modifier) {
    val focusManager = LocalFocusManager.current
    val focusRequester = remember { FocusRequester() }
    val commits = rememberSaveable(task.id, saver = DraftCommits.Saver) { DraftCommits() }
    val stored = task.description.orEmpty()
    val textState = rememberSaveable(task.id) { mutableStateOf(stored) }
    var text by textState
    var editing by rememberSaveable(task.id) { mutableStateOf(false) }
    var wasFocused by remember(task.id, editing) { mutableStateOf(false) }
    val latestStored by rememberUpdatedState(stored)

    LaunchedEffect(task.id, stored) {
        text = commits.follow(draft = text, stored = stored)
    }

    LaunchedEffect(editing) {
        if (editing) {
            commits.begin(text)
            focusRequester.requestFocus()
        }
    }

    LaunchedEffect(task.id, text, editing) {
        if (!editing) return@LaunchedEffect
        if (text == latestStored) return@LaunchedEffect
        delay(DESCRIPTION_DEBOUNCE_MS)
        val snapshot = textState.value
        if (snapshot == latestStored) return@LaunchedEffect
        store.launchAction {
            val saved = detailSetDescription(task.id, snapshot)
            if (saved) {
                commits.rebase(snapshot)
            } else {
                val currentStored = data.value.items[task.id]?.description.orEmpty()
                commits.onWriteFailed(attempted = snapshot, stored = currentStored)
            }
        }
    }

    fun flush() {
        val draft = commits.take(draft = textState.value, explicit = true) ?: return
        if (draft == latestStored) return
        store.launchAction {
            val saved = detailSetDescription(task.id, draft)
            if (!saved) {
                val currentStored = data.value.items[task.id]?.description.orEmpty()
                commits.onWriteFailed(attempted = draft, stored = currentStored)
            }
        }
    }

    DisposableEffect(task.id) {
        onDispose {
            flush()
        }
    }

    Column(
        modifier = modifier.fillMaxWidth().padding(top = Tokens.Space.medium),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.tasks_detail_description_label),
                style = Tokens.Typography.label.style,
                color = Tokens.Text.secondary.color,
                modifier = Modifier.weight(1f).semantics { heading() }
            )
            if (editing) {
                TextButton(
                    onClick = {
                        flush()
                        editing = false
                        focusManager.clearFocus()
                    },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.detail.description.done")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_detail_done),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.tint.color
                    )
                }
            } else if (text.isNotEmpty()) {
                TextButton(
                    onClick = { editing = true },
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.detail.description.edit")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_detail_edit),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.tint.color
                    )
                }
            }
        }

        if (editing) {
            Box(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = DESCRIPTION_MIN_EDITOR_HEIGHT)
                        .padding(vertical = Tokens.Space.tight)
            ) {
                if (text.isEmpty()) {
                    Text(
                        text = stringResource(R.string.tasks_detail_description_placeholder),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.tertiary.color
                    )
                }
                BasicTextField(
                    value = text,
                    onValueChange = { next ->
                        commits.begin(text)
                        text = next
                    },
                    textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
                    cursorBrush = SolidColor(Tokens.Text.tint.color),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = DESCRIPTION_MIN_EDITOR_HEIGHT)
                            .focusRequester(focusRequester)
                            .onFocusChanged { state ->
                                if (state.isFocused) {
                                    wasFocused = true
                                } else if (wasFocused && editing) {
                                    wasFocused = false
                                    flush()
                                    editing = false
                                }
                            }
                            .testTag("tasks.detail.description.field")
                )
            }
        } else {
            val codeBg = Tokens.Canvas.surfaceActive.color
            val linkColor = Tokens.Text.tint.color
            val rendered =
                remember(text, codeBg, linkColor) {
                    TaskDescriptionMarkdown.render(
                        text,
                        TaskDescriptionMarkdown.Styles(codeBackground = codeBg, linkColor = linkColor)
                    )
                }
            Box(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .clickable(role = Role.Button) { editing = true }
                        .padding(vertical = Tokens.Space.tight)
                        .testTag("tasks.detail.description.preview"),
                contentAlignment = Alignment.CenterStart
            ) {
                if (text.isEmpty()) {
                    Text(
                        text = stringResource(R.string.tasks_detail_description_placeholder),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.tertiary.color
                    )
                } else {
                    Text(
                        text = rendered,
                        style = Tokens.Typography.body.style,
                        color = Tokens.Text.primary.color
                    )
                }
            }
        }
    }
}

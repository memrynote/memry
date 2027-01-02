package com.memrynote.app.features.tasks.composer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.QuickAddPicks
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.defaultDueDate
import com.memrynote.app.features.tasks.store.noteSuggestions
import com.memrynote.app.features.tasks.store.parseQuickAdd
import com.memrynote.app.features.tasks.store.pickedProjectIdInText
import com.memrynote.app.features.tasks.store.resolveProjectId
import com.memrynote.app.features.tasks.ui.TaskStatusIcon
import com.memrynote.core.QuickAddParse
import com.memrynote.core.RelatedItemRecord
import java.util.Locale
import kotlinx.coroutines.delay

private const val NOTE_SEARCH_DEBOUNCE_MS = 120L

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskComposerSheet(
    store: TasksStore,
    request: TaskComposerRequest,
    initialText: String,
    onTextChanged: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var titleField by rememberSaveable(request.id, stateSaver = TextFieldValue.Saver) {
        mutableStateOf(TextFieldValue(text = initialText, selection = TextRange(initialText.length)))
    }
    var draft by rememberSaveable(request.id, stateSaver = TaskComposerDraft.Saver) {
        mutableStateOf(TaskComposerDraft())
    }
    var picks by rememberSaveable(request.id, stateSaver = QuickAddPicksSaver) {
        mutableStateOf(QuickAddPicks())
    }
    var parse by remember(request.id) { mutableStateOf<QuickAddParse?>(null) }
    var noteMatches by remember(request.id) { mutableStateOf<List<RelatedItemRecord>>(emptyList()) }
    var submitting by remember(request.id) { mutableStateOf(false) }

    var reminderPage by rememberSaveable(request.id) { mutableStateOf(false) }
    var showWhenSheet by rememberSaveable(request.id) { mutableStateOf(false) }
    var showStartSheet by rememberSaveable(request.id) { mutableStateOf(false) }
    var showParentPicker by rememberSaveable(request.id) { mutableStateOf(false) }
    var showHelpSheet by rememberSaveable(request.id) { mutableStateOf(false) }

    val focusRequester = remember { FocusRequester() }
    val failure by store.failure.collectAsStateWithLifecycle()

    LaunchedEffect(request.id) {
        focusRequester.requestFocus()
    }

    LaunchedEffect(titleField.text) {
        onTextChanged(titleField.text)
        parse =
            if (titleField.text.isBlank()) {
                null
            } else {
                store.parseQuickAdd(titleField.text)
            }
    }

    val trigger = remember(titleField.text) { QuickAddTrigger.detect(titleField.text) }
    val ghost =
        remember(titleField.text, trigger) {
            QuickAddGhost.predict(
                value = titleField.text,
                trigger = trigger,
                now = store.localNow(),
                parsing = store.parsing
            )
        }

    LaunchedEffect(trigger) {
        if (trigger != null && trigger.kind == QuickAddTrigger.Kind.NOTE_LINK) {
            delay(NOTE_SEARCH_DEBOUNCE_MS)
            noteMatches = store.noteSuggestions(trigger.query)
        } else {
            noteMatches = emptyList()
        }
    }

    val pickedProject = remember(titleField.text, picks) { pickedProjectIdInText(titleField.text, picks) }
    val values = TaskComposerValues.resolve(
        text = titleField.text,
        parse = parse,
        draft = draft,
        request = request,
        fallbackDue = store.defaultDueDate(),
        resolveProject = { parsedProject, preferred ->
            store.resolveProjectId(pickedProject ?: parsedProject, preferred)
        }
    )

    val suggestions = buildQuickAddOptions(store = store, trigger = trigger, noteMatches = noteMatches)

    fun setTitleText(next: String) {
        titleField = TextFieldValue(text = next, selection = TextRange(next.length))
    }

    fun acceptGhost(): Boolean {
        val activeGhost = ghost ?: return false
        setTitleText(activeGhost.accept(titleField.text))
        return true
    }

    fun pickOption(option: QuickAddOption) {
        val active = trigger ?: return
        when (active.kind) {
            QuickAddTrigger.Kind.PROJECT -> {
                val marker = option.replacement.removePrefix("+").lowercase(Locale.ROOT)
                picks = picks.copy(projects = picks.projects + (marker to option.id))
            }

            QuickAddTrigger.Kind.NOTE_LINK -> {
                val title = option.label.lowercase(Locale.ROOT)
                picks = picks.copy(notes = picks.notes + (title to option.id))
            }

            QuickAddTrigger.Kind.DATE_PHRASE,
            QuickAddTrigger.Kind.PRIORITY,
            QuickAddTrigger.Kind.TAG,
            QuickAddTrigger.Kind.REPEAT -> Unit
        }
        setTitleText(QuickAddTrigger.replace(titleField.text, start = active.start, replacement = option.replacement))
    }

    fun submit() {
        if (submitting || titleField.text.isBlank()) return
        val rawText = titleField.text
        val currentDraft = draft
        val currentPicks = picks
        val notes = currentDraft.notes
        submitting = true
        store.launchAction {
            val freshParse = parseQuickAdd(rawText)
            val submitPickedProject = pickedProjectIdInText(rawText, currentPicks)
            val resolved = TaskComposerValues.resolve(
                text = rawText,
                parse = freshParse,
                draft = currentDraft,
                request = request,
                fallbackDue = defaultDueDate(),
                resolveProject = { parsedProject, preferred ->
                    resolveProjectId(submitPickedProject ?: parsedProject, preferred)
                }
            )
            val created =
                createComposedTask(
                    values = resolved,
                    notes = notes,
                    noteTitles = freshParse?.noteTitles.orEmpty(),
                    picks = currentPicks
                )
            submitting = false
            if (created != null) {
                setTitleText("")
                onTextChanged("")
                picks = QuickAddPicks()
                draft = currentDraft.resetForNext()
                focusRequester.requestFocus()
            }
        }
    }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.tasks_composer_label),
        skipPartiallyExpanded = true
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .imePadding()
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
                    .testTag("tasks.addTask.sheet"),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            val activeFailure = failure
            if (activeFailure != null) {
                ErrorNotice(error = activeFailure)
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.Top
            ) {
                TaskStatusIcon(
                    statusType = "todo",
                    isDone = false,
                    modifier = Modifier.padding(top = Tokens.Space.tight)
                )
                QuickAddField(
                    value = titleField,
                    onValueChange = { titleField = it },
                    spans = parse?.spans.orEmpty(),
                    ghostRemainder = ghost?.remainder,
                    focusRequester = focusRequester,
                    onAcceptGhost = ::acceptGhost,
                    onSubmit = ::submit,
                    onClose = onDismiss,
                    modifier = Modifier.weight(1f)
                )
            }
            BasicTextField(
                value = draft.notes,
                onValueChange = { draft = draft.copy(notes = it) },
                textStyle = Tokens.Typography.supporting.style.copy(color = Tokens.Text.secondary.color),
                cursorBrush = SolidColor(Tokens.Text.tint.color),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                maxLines = 4,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .padding(start = Tokens.Space.section)
                        .testTag("tasks.addTask.notes"),
                decorationBox = { inner ->
                    if (draft.notes.isEmpty()) {
                        Text(
                            text = stringResource(R.string.tasks_composer_notes),
                            style = Tokens.Typography.supporting.style,
                            color = Tokens.Text.tertiary.color
                        )
                    }
                    inner()
                }
            )
            if (ghost != null) {
                QuickAddGhostPill(ghost = ghost, onAccept = { acceptGhost() })
            }
            if (suggestions.isNotEmpty()) {
                QuickAddSuggestionsRow(options = suggestions, onPick = ::pickOption)
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TaskComposerChips(
                    store = store,
                    values = values,
                    onSetRule = { rule ->
                        val next = rule?.let { TaskComposerDraft.Rule.Set(it, values.repeatFrom) }
                        draft = draft.copy(rule = next ?: TaskComposerDraft.Rule.Cleared)
                    },
                    onReminder = { draft = draft.copy(reminder = it) },
                    onSetDueDate = { picked ->
                        draft =
                            draft.copy(
                                due =
                                    if (picked == null) {
                                        TaskComposerDraft.Due.Cleared
                                    } else {
                                        TaskComposerDraft.Due.Set(date = picked, time = values.dueTime)
                                    }
                            )
                    },
                    onOpenWhenSheet = { remind ->
                        reminderPage = remind
                        showWhenSheet = true
                    },
                    onSetPriority = { level -> draft = draft.copy(priority = level) },
                    onSelectProject = { projectId -> draft = draft.copy(projectId = projectId, statusId = null) },
                    onSelectStatus = { statusId -> draft = draft.copy(statusId = statusId) },
                    onToggleTag = { tag ->
                        val next =
                            if (draft.tags.any { it.equals(tag, ignoreCase = true) }) {
                                draft.tags.filterNot { it.equals(tag, ignoreCase = true) }
                            } else {
                                draft.tags + tag
                            }
                        draft = draft.copy(tags = next)
                    },
                    onNewTagInline = {
                        val prefix = if (titleField.text.isEmpty() || titleField.text.endsWith(" ")) "#" else " #"
                        setTitleText(titleField.text + prefix)
                    },
                    onOpenParentPicker = { showParentPicker = true },
                    onOpenStartDate = { showStartSheet = true },
                    onOpenHelp = { showHelpSheet = true },
                    modifier = Modifier.weight(1f)
                )
                FilledIconButton(
                    onClick = ::submit,
                    enabled = values.canSubmit && !submitting,
                    colors =
                        IconButtonDefaults.filledIconButtonColors(
                            containerColor = Tokens.Tint.base.color,
                            contentColor = Tokens.Tint.foreground.color
                        ),
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.addTask.submit")
                ) {
                    Icon(
                        imageVector = MemryIcons.arrowUp,
                        contentDescription = stringResource(R.string.tasks_add_task)
                    )
                }
            }
        }
    }

    TaskComposerOverlays(
        store = store,
        values = values,
        draft = draft,
        onDraftChange = { draft = it },
        showWhenSheet = showWhenSheet,
        reminderPage = reminderPage,
        onDismissWhenSheet = { showWhenSheet = false },
        showStartSheet = showStartSheet,
        onDismissStartSheet = { showStartSheet = false },
        showParentPicker = showParentPicker,
        onDismissParentPicker = { showParentPicker = false },
        showHelpSheet = showHelpSheet,
        onDismissHelpSheet = { showHelpSheet = false }
    )
}

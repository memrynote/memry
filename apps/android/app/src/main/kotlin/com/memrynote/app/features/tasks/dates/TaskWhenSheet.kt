package com.memrynote.app.features.tasks.dates

import android.text.format.DateFormat
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskTimeText
import com.memrynote.app.features.tasks.store.TaskWhenReading
import com.memrynote.app.features.tasks.store.TasksStore

private enum class WhenSheetPage {
    ROOT,
    REPEAT,
    REMINDERS,
    START
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskWhenSheet(
    store: TasksStore,
    target: TaskWhenTarget,
    onDismiss: () -> Unit,
    reminderPage: Boolean = false,
    onCommitDraft: (draft: TaskWhenDraft, original: TaskWhenDraft) -> Unit = { _, _ -> }
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)
    val weekStartsOn by store.weekStartsOn.collectAsStateWithLifecycle()
    val original =
        remember(target) {
            when (target) {
                is TaskWhenTarget.Draft -> target.initial
                is TaskWhenTarget.Task -> TaskWhenDraft.from(target.task)
            }
        }
    val taskId = (target as? TaskWhenTarget.Task)?.task?.id
    val reminders = activeTaskReminders(store, taskId)
    var draft by rememberSaveable(original, stateSaver = whenSaver) { mutableStateOf(original) }
    var page by rememberSaveable {
        mutableStateOf(if (reminderPage) WhenSheetPage.REMINDERS else WhenSheetPage.ROOT)
    }
    var showTimePicker by remember { mutableStateOf(false) }

    fun applyReading(reading: TaskWhenReading) {
        val nextDate =
            reading.date
                ?: if (reading.time != null && draft.date == null) store.today() else draft.date
        val nextTime = reading.time ?: draft.time
        val nextRule = reading.rule ?: draft.rule
        draft = draft.copy(date = nextDate, time = nextTime, rule = nextRule)
    }

    fun commit() {
        when (target) {
            is TaskWhenTarget.Draft -> {
                onCommitDraft(draft, original)
                onDismiss()
            }

            is TaskWhenTarget.Task -> {
                val liveTask = store.data.value.items[target.task.id] ?: target.task
                val finalDraft = draft
                store.launchAction {
                    TaskWhenCommit.write(
                        store = this,
                        task = liveTask,
                        original = original,
                        draft = finalDraft
                    )
                }
                onDismiss()
            }
        }
    }

    val sheetTitle =
        when (page) {
            WhenSheetPage.ROOT -> stringResource(R.string.tasks_when_title)
            WhenSheetPage.REPEAT -> stringResource(R.string.tasks_filter_repeat)
            WhenSheetPage.REMINDERS -> stringResource(R.string.reminders_remind_me)
            WhenSheetPage.START -> stringResource(R.string.tasks_detail_field_start_date)
        }

    MemrySheet(
        onDismissRequest = { if (page == WhenSheetPage.ROOT) onDismiss() else page = WhenSheetPage.ROOT },
        title = sheetTitle,
        skipPartiallyExpanded = true,
        confirm = {
            if (page != WhenSheetPage.ROOT) {
                TextButton(
                    onClick = { page = WhenSheetPage.ROOT },
                    modifier =
                        Modifier.sizeIn(
                            minWidth = Tokens.Size.minimumHitArea,
                            minHeight = Tokens.Size.minimumHitArea
                        )
                ) {
                    Text(
                        text = stringResource(R.string.tasks_detail_done),
                        style = Tokens.Typography.label.style,
                        color = Tokens.Text.tint.color
                    )
                }
            } else {
                TextButton(
                    onClick = ::commit,
                    modifier =
                        Modifier
                            .sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                            .testTag("tasks.when.done")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_detail_done),
                        style = Tokens.Typography.label.style,
                        color = Tokens.Text.tint.color
                    )
                }
            }
        }
    ) {
        when (page) {
            WhenSheetPage.ROOT -> {
                WhenRootContent(
                    store = store,
                    draft = draft,
                    weekStartsOn = weekStartsOn,
                    is24Hour = is24Hour,
                    locale = locale,
                    onApplyReading = ::applyReading,
                    onSelectDate = { date -> draft = draft.copy(date = TaskDates.key(date)) },
                    onAddTime = {
                        draft =
                            draft.copy(
                                date = draft.date ?: store.today(),
                                time = TaskTimeText.DEFAULT_TIME
                            )
                    },
                    onPickTime = { showTimePicker = true },
                    onClearTime = { draft = draft.copy(time = null) },
                    onOpenRepeat = { page = WhenSheetPage.REPEAT },
                    onOpenStart = { page = WhenSheetPage.START },
                    reminder = reminderSummary(reminders, draft.reminder),
                    onRemind = { page = WhenSheetPage.REMINDERS },
                    onRemoveDate = { draft = draft.copy(date = null, time = null) }
                )
            }

            WhenSheetPage.REPEAT -> RepeatPage(store, original, draft) { next ->
                draft = next
            }

            WhenSheetPage.REMINDERS -> {
                if (taskId != null) {
                    TaskRemindersSection(store, taskId, reminders)
                } else {
                    DraftRemindersPage(draft.reminder) {
                        draft = draft.copy(reminder = it)
                        page = WhenSheetPage.ROOT
                    }
                }
            }

            WhenSheetPage.START -> {
                WhenStartPageContent(
                    store = store,
                    startDate = draft.startDate,
                    weekStartsOn = weekStartsOn,
                    onSelectStart = { date -> draft = draft.copy(startDate = TaskDates.key(date)) },
                    onRemoveStart = {
                        draft = draft.copy(startDate = null)
                        page = WhenSheetPage.ROOT
                    },
                    onBack = { page = WhenSheetPage.ROOT }
                )
            }
        }
    }

    if (showTimePicker) {
        TaskTimePickerDialog(
            initialTime = draft.time ?: TaskTimeText.DEFAULT_TIME,
            is24Hour = is24Hour,
            onDismiss = { showTimePicker = false },
            onConfirm = { picked ->
                draft = draft.copy(date = draft.date ?: store.today(), time = picked)
                showTimePicker = false
            }
        )
    }
}

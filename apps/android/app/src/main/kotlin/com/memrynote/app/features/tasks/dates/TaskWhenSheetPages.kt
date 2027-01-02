package com.memrynote.app.features.tasks.dates

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskDueLabel
import com.memrynote.app.features.tasks.store.TaskTimeText
import com.memrynote.app.features.tasks.store.TaskWhenReading
import com.memrynote.app.features.tasks.store.TasksStore
import java.time.LocalDate
import java.util.Locale

@Suppress("LongParameterList", "LongMethod")
@Composable
internal fun WhenRootContent(
    store: TasksStore,
    draft: TaskWhenDraft,
    weekStartsOn: Int,
    is24Hour: Boolean,
    locale: Locale,
    onApplyReading: (TaskWhenReading) -> Unit,
    onSelectDate: (LocalDate) -> Unit,
    onAddTime: () -> Unit,
    onPickTime: () -> Unit,
    onClearTime: () -> Unit,
    onOpenRepeat: () -> Unit,
    reminder: String,
    onRemind: () -> Unit,
    onOpenStart: () -> Unit,
    onRemoveDate: () -> Unit
) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        TaskWhenNaturalField(store = store, onApply = onApplyReading)
        HorizontalDivider(color = Tokens.Line.border.color)
        TaskMonthCalendar(
            selectedDate = TaskDates.parseDay(draft.date),
            today = store.clock().toLocalDate(),
            weekStartsOn = weekStartsOn,
            onSelectDate = onSelectDate,
            showTodayButton = false,
            tagPrefix = "tasks.when"
        )
        HorizontalDivider(color = Tokens.Line.border.color)
        WhenTimeRow(
            date = draft.date,
            time = draft.time,
            is24Hour = is24Hour,
            locale = locale,
            onAddTime = onAddTime,
            onPickTime = onPickTime,
            onClearTime = onClearTime
        )
        TextButton(onClick = onOpenRepeat, modifier = Modifier.testTag("tasks.when.repeat")) {
            val summary = draft.rule?.let { repeatSummary(it) } ?: stringResource(R.string.tasks_repeat_never)
            Text(stringResource(R.string.tasks_filter_repeat) + ": " + summary)
        }
        val startValue =
            draft.startDate?.let { start ->
                TaskDueLabel.make(
                    date = start,
                    time = null,
                    today = store.today(),
                    isDone = false,
                    locale = locale
                )?.day?.resolve() ?: start
            } ?: stringResource(R.string.tasks_when_none)
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button, onClick = onOpenStart)
                    .testTag("tasks.when.startRow"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small)
        ) {
            Text(
                text = stringResource(R.string.tasks_detail_field_start_date),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = startValue,
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
            Icon(
                imageVector = MemryIcons.chevronForward,
                contentDescription = null,
                tint = Tokens.Text.tertiary.color
            )
        }
        TextButton(onClick = onRemind, modifier = Modifier.fillMaxWidth().testTag("tasks.when.reminders")) {
            Text(stringResource(R.string.reminders_remind_me), Modifier.weight(1f))
            Text(reminder)
        }
        if (draft.date != null) {
            HorizontalDivider(color = Tokens.Line.border.color)
            TextButton(
                onClick = onRemoveDate,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .testTag("tasks.when.removeDate")
            ) {
                Text(
                    text = stringResource(R.string.tasks_date_remove),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Interaction.destructive.color
                )
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun WhenTimeRow(
    date: String?,
    time: String?,
    is24Hour: Boolean,
    locale: Locale,
    onAddTime: () -> Unit,
    onPickTime: () -> Unit,
    onClearTime: () -> Unit
) {
    if (date != null && time != null) {
        val display = TaskTimeText.prettyTime(time, is24Hour = is24Hour, locale = locale) ?: time
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.tasks_date_time),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.weight(1f)
            )
            TextButton(
                onClick = onPickTime,
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .testTag("tasks.when.time")
            ) {
                Text(text = display, style = Tokens.Typography.supporting.style, color = Tokens.Text.tint.color)
            }
            IconButton(
                onClick = onClearTime,
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .testTag("tasks.when.clearTime")
            ) {
                Icon(
                    imageVector = MemryIcons.cancel,
                    contentDescription = stringResource(R.string.tasks_date_clear_time),
                    tint = Tokens.Text.tertiary.color
                )
            }
        }
    } else {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button, onClick = onAddTime)
                    .testTag("tasks.when.addTime"),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.tasks_date_time),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = stringResource(R.string.tasks_date_add_time),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        }
    }
}

@Suppress("LongParameterList")
@Composable
internal fun WhenStartPageContent(
    store: TasksStore,
    startDate: String?,
    weekStartsOn: Int,
    onSelectStart: (LocalDate) -> Unit,
    onRemoveStart: () -> Unit,
    onBack: () -> Unit
) {
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
    ) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button, onClick = onBack),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.back,
                contentDescription = stringResource(R.string.design_back),
                tint = Tokens.Text.secondary.color
            )
            Text(
                text = stringResource(R.string.tasks_when_title),
                style = Tokens.Typography.supporting.style,
                color = Tokens.Text.secondary.color
            )
        }
        TaskMonthCalendar(
            selectedDate = TaskDates.parseDay(startDate),
            today = store.clock().toLocalDate(),
            weekStartsOn = weekStartsOn,
            onSelectDate = onSelectStart,
            showTodayButton = true,
            tagPrefix = "tasks.when.start"
        )
        if (startDate != null) {
            HorizontalDivider(color = Tokens.Line.border.color)
            TextButton(
                onClick = onRemoveStart,
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .testTag("tasks.when.start.remove")
            ) {
                Text(
                    text = stringResource(R.string.tasks_when_remove_start),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Interaction.destructive.color
                )
            }
        }
    }
}

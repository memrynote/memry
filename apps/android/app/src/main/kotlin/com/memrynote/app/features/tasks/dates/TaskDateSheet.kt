package com.memrynote.app.features.tasks.dates

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskDateSuggestion
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskTimeText
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.dateSuggestions

private val SUGGESTION_ICON_SIZE = 18.dp
private const val DEFAULT_PICKER_HOUR = 9

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
@Composable
fun TaskDateSheet(
    title: String,
    date: String?,
    time: String?,
    allowsTime: Boolean,
    store: TasksStore,
    onDismiss: () -> Unit,
    onCommit: (date: String?, time: String?) -> Unit,
    footer: (@Composable () -> Unit)? = null
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)
    val weekStartsOn by store.weekStartsOn.collectAsStateWithLifecycle()
    val initialDay = date?.take(10)
    var draftDate by remember(date) { mutableStateOf(initialDay) }
    var draftTime by remember(date, time, allowsTime) {
        mutableStateOf(if (allowsTime && initialDay != null) time else null)
    }
    var showTimePicker by remember { mutableStateOf(false) }

    fun commitAndClose(nextDate: String?, nextTime: String?) {
        onCommit(nextDate, if (nextDate != null && allowsTime) nextTime else null)
        onDismiss()
    }

    MemrySheet(
        onDismissRequest = onDismiss,
        title = title,
        skipPartiallyExpanded = true,
        confirm = {
            TextButton(
                onClick = { commitAndClose(draftDate, draftTime) },
                modifier =
                    Modifier
                        .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                        .testTag("tasks.date.done")
            ) {
                Text(
                    text = stringResource(R.string.tasks_detail_done),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.tint.color
                )
            }
        }
    ) {
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small),
            verticalArrangement = Arrangement.spacedBy(Tokens.Space.medium)
        ) {
            val currentText =
                if (draftDate == null) {
                    stringResource(R.string.tasks_date_no_date)
                } else {
                    val longDay = TaskDates.longDateText(draftDate.orEmpty(), locale)
                    val pretty =
                        if (allowsTime) {
                            draftTime?.let { TaskTimeText.prettyTime(it, is24Hour = is24Hour, locale = locale) }
                        } else {
                            null
                        }
                    if (pretty != null) {
                        stringResource(R.string.tasks_date_with_time, longDay, pretty)
                    } else {
                        longDay
                    }
                }
            Text(
                text = currentText,
                style = Tokens.Typography.label.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.testTag("tasks.date.current")
            )
            TaskDateNaturalField(
                store = store,
                onSelect = { parsed -> commitAndClose(parsed.date, parsed.time ?: draftTime) }
            )
            HorizontalDivider(color = Tokens.Line.border.color)
            val suggestions = store.dateSuggestions()
            Column {
                for (suggestion in suggestions) {
                    DateSuggestionRow(
                        suggestion = suggestion,
                        isSelected = draftDate == suggestion.date,
                        dateLabel = TaskDates.weekdayDate(suggestion.date, locale),
                        onClick = { commitAndClose(suggestion.date, draftTime) }
                    )
                }
            }
            HorizontalDivider(color = Tokens.Line.border.color)
            TaskMonthCalendar(
                selectedDate = TaskDates.parseDay(draftDate),
                today = store.clock().toLocalDate(),
                weekStartsOn = weekStartsOn,
                onSelectDate = { picked -> draftDate = TaskDates.key(picked) }
            )
            if (allowsTime && draftDate != null) {
                HorizontalDivider(color = Tokens.Line.border.color)
                DateSheetTimeSection(
                    draftTime = draftTime,
                    is24Hour = is24Hour,
                    locale = locale,
                    onAddTime = { draftTime = TaskTimeText.DEFAULT_TIME },
                    onPickTime = { showTimePicker = true },
                    onClearTime = { draftTime = null }
                )
            }
            if (date != null || draftDate != null) {
                HorizontalDivider(color = Tokens.Line.border.color)
                TextButton(
                    onClick = { commitAndClose(null, null) },
                    modifier =
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("tasks.date.remove")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_date_remove),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Interaction.destructive.color
                    )
                }
            }
            if (footer != null) {
                HorizontalDivider(color = Tokens.Line.border.color)
                footer()
            }
        }
    }

    if (showTimePicker) {
        TaskTimePickerDialog(
            initialTime = draftTime ?: TaskTimeText.DEFAULT_TIME,
            is24Hour = is24Hour,
            onDismiss = { showTimePicker = false },
            onConfirm = { picked ->
                draftTime = picked
                showTimePicker = false
            }
        )
    }
}

@Composable
private fun DateSuggestionRow(
    suggestion: TaskDateSuggestion,
    isSelected: Boolean,
    dateLabel: String,
    onClick: () -> Unit
) {
    val label = suggestion.kind.label.resolve()
    val (icon, tint) = suggestionIconAndTint(suggestion.kind)
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onClick)
                .semantics(mergeDescendants = true) {
                    contentDescription = "$label, $dateLabel"
                    selected = isSelected
                }
                .testTag("tasks.date.suggestion.${suggestion.kind.rawValue}"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.medium),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(SUGGESTION_ICON_SIZE)
        )
        Text(
            text = label,
            style = Tokens.Typography.body.style,
            color = Tokens.Text.primary.color,
            modifier = Modifier.weight(1f)
        )
        Text(
            text = dateLabel,
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color
        )
        if (isSelected) {
            Icon(
                imageVector = MemryIcons.check,
                contentDescription = null,
                tint = Tokens.Text.primary.color,
                modifier = Modifier.size(SUGGESTION_ICON_SIZE)
            )
        }
    }
}

@Composable
private fun suggestionIconAndTint(kind: TaskDateSuggestion.Kind): Pair<ImageVector, Color> = when (kind) {
    TaskDateSuggestion.Kind.TODAY -> MemryIcons.star to Tokens.Task.star.color
    TaskDateSuggestion.Kind.TOMORROW -> MemryIcons.calendar to Tokens.Task.dueTomorrow.color
    TaskDateSuggestion.Kind.WEEKEND -> MemryIcons.sunny to Tokens.Task.dueToday.color
    TaskDateSuggestion.Kind.NEXT_WEEK -> MemryIcons.eventUpcoming to Tokens.Task.dueUpcoming.color
}

@Suppress("LongParameterList", "LongMethod")
@Composable
private fun DateSheetTimeSection(
    draftTime: String?,
    is24Hour: Boolean,
    locale: java.util.Locale,
    onAddTime: () -> Unit,
    onPickTime: () -> Unit,
    onClearTime: () -> Unit
) {
    if (draftTime != null) {
        val display = TaskTimeText.prettyTime(draftTime, is24Hour = is24Hour, locale = locale) ?: draftTime
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.tasks_date_time),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(
                    onClick = onPickTime,
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.date.time")
                ) {
                    Text(
                        text = display,
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Text.tint.color
                    )
                }
                TextButton(
                    onClick = onClearTime,
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .testTag("tasks.date.clearTime")
                ) {
                    Text(
                        text = stringResource(R.string.tasks_date_clear_time),
                        style = Tokens.Typography.supporting.style,
                        color = Tokens.Interaction.destructive.color
                    )
                }
            }
        }
    } else {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button, onClick = onAddTime)
                    .testTag("tasks.date.addTime"),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.schedule,
                contentDescription = null,
                tint = Tokens.Text.secondary.color,
                modifier = Modifier.size(SUGGESTION_ICON_SIZE)
            )
            Text(
                text = stringResource(R.string.tasks_date_add_time),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.primary.color
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskTimePickerDialog(initialTime: String, is24Hour: Boolean, onDismiss: () -> Unit, onConfirm: (String) -> Unit) {
    val (hour, minute) = TaskTimeText.parseHourMinute(initialTime) ?: (DEFAULT_PICKER_HOUR to 0)
    val state = rememberTimePickerState(initialHour = hour, initialMinute = minute, is24Hour = is24Hour)
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = stringResource(R.string.tasks_date_time),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = { TimePicker(state = state) },
        confirmButton = {
            TextButton(onClick = { onConfirm(TaskTimeText.formatHourMinute(state.hour, state.minute)) }) {
                Text(stringResource(R.string.tasks_detail_done))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.tasks_row_cancel))
            }
        }
    )
}

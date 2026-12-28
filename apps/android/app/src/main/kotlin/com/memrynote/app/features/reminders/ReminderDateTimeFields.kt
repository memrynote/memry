package com.memrynote.app.features.reminders

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun ReminderDateTimeFields(
    value: ZonedDateTime,
    onValueChange: (ZonedDateTime) -> Unit,
    earliestDate: LocalDate,
    modifier: Modifier = Modifier,
    dateLabel: String = stringResource(R.string.reminders_date),
    timeLabel: String = stringResource(R.string.reminders_time)
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)
    var showDateDialog by rememberSaveable { mutableStateOf(false) }
    var showTimeDialog by rememberSaveable { mutableStateOf(false) }

    val dateFormatter =
        remember(locale) { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale) }
    val timeFormatter =
        remember(locale, is24Hour) {
            val pattern =
                try {
                    DateFormat.getBestDateTimePattern(locale, if (is24Hour) "Hm" else "hma")
                } catch (
                    @Suppress("TooGenericExceptionCaught")
                    _: RuntimeException
                ) {
                    if (is24Hour) "HH:mm" else "h:mm a"
                }
            DateTimeFormatter.ofPattern(pattern, locale)
        }
    val dateText = dateFormatter.format(value.toLocalDate())
    val timeText = timeFormatter.format(value.toLocalTime())
    val listColors =
        ListItemDefaults.colors(
            containerColor = Tokens.Canvas.background.color,
            headlineColor = Tokens.Text.primary.color,
            trailingIconColor = Tokens.Text.tint.color
        )

    Column(modifier = modifier.fillMaxWidth()) {
        ListItem(
            headlineContent = {
                Text(
                    text = dateLabel,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            },
            trailingContent = {
                Text(
                    text = dateText,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.tint.color
                )
            },
            colors = listColors,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button) { showDateDialog = true }
                    .semantics(mergeDescendants = true) {}
                    .testTag("reminders.field.date")
        )
        HorizontalDivider(color = Tokens.Line.border.color)
        ListItem(
            headlineContent = {
                Text(
                    text = timeLabel,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            },
            trailingContent = {
                Text(
                    text = timeText,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.tint.color
                )
            },
            colors = listColors,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .clickable(role = Role.Button) { showTimeDialog = true }
                    .semantics(mergeDescendants = true) {}
                    .testTag("reminders.field.time")
        )
    }

    if (showDateDialog) {
        ReminderDatePickerDialog(
            selectedDate = value.toLocalDate(),
            earliestDate = earliestDate,
            onDismiss = { showDateDialog = false },
            onConfirm = { picked ->
                onValueChange(
                    ZonedDateTime.of(
                        picked,
                        value.toLocalTime(),
                        value.zone
                    )
                )
                showDateDialog = false
            }
        )
    }

    if (showTimeDialog) {
        ReminderTimePickerDialog(
            hour = value.hour,
            minute = value.minute,
            is24Hour = is24Hour,
            title = timeLabel,
            onDismiss = { showTimeDialog = false },
            onConfirm = { hour, minute ->
                onValueChange(value.withHour(hour).withMinute(minute).withSecond(0).withNano(0))
                showTimeDialog = false
            }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReminderDatePickerDialog(
    selectedDate: LocalDate,
    earliestDate: LocalDate,
    onDismiss: () -> Unit,
    onConfirm: (LocalDate) -> Unit
) {
    val earliestMillis =
        remember(earliestDate) { earliestDate.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }
    val initialMillis =
        remember(selectedDate, earliestDate) {
            val clamped = if (selectedDate.isBefore(earliestDate)) earliestDate else selectedDate
            clamped.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        }
    val selectable =
        remember(earliestMillis, earliestDate.year) {
            object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long): Boolean = utcTimeMillis >= earliestMillis

                override fun isSelectableYear(year: Int): Boolean = year >= earliestDate.year
            }
        }
    val state =
        rememberDatePickerState(
            initialSelectedDateMillis = initialMillis,
            selectableDates = selectable
        )
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(
                onClick = {
                    val millis = state.selectedDateMillis
                    if (millis != null) {
                        val picked = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()
                        onConfirm(picked)
                    } else {
                        onDismiss()
                    }
                },
                modifier = Modifier.testTag("reminders.dateDialog.ok")
            ) {
                Text(
                    text = stringResource(R.string.reminders_ok),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.tint.color
                )
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier.testTag("reminders.dateDialog.cancel")
            ) {
                Text(
                    text = stringResource(R.string.reminders_cancel),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.secondary.color
                )
            }
        }
    ) {
        DatePicker(state = state)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList")
@Composable
private fun ReminderTimePickerDialog(
    hour: Int,
    minute: Int,
    is24Hour: Boolean,
    title: String,
    onDismiss: () -> Unit,
    onConfirm: (hour: Int, minute: Int) -> Unit
) {
    val state = rememberTimePickerState(initialHour = hour, initialMinute = minute, is24Hour = is24Hour)
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Tokens.Canvas.background.color,
        title = {
            Text(
                text = title,
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color
            )
        },
        text = { TimePicker(state = state) },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(state.hour, state.minute) },
                modifier = Modifier.testTag("reminders.timeDialog.ok")
            ) {
                Text(
                    text = stringResource(R.string.reminders_ok),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.tint.color
                )
            }
        },
        dismissButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier.testTag("reminders.timeDialog.cancel")
            ) {
                Text(
                    text = stringResource(R.string.reminders_cancel),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.secondary.color
                )
            }
        }
    )
}

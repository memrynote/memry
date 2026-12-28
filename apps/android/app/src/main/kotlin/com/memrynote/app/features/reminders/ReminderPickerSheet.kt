@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.features.reminders

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.memrynote.app.R
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.core.ReminderItem
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

sealed interface ReminderPickerMode {
    data object Add : ReminderPickerMode

    data class Edit(val reminder: ReminderItem) : ReminderPickerMode
}

private const val DEFAULT_CUSTOM_HOUR = 9
private const val NOTE_MIN_LINES = 2
private const val NOTE_MAX_LINES = 4

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongParameterList", "LongMethod")
@Composable
fun ReminderPickerSheet(
    mode: ReminderPickerMode,
    now: Instant,
    onChoose: (Instant, String?, ReminderOrigin) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    zone: ZoneId = ZoneId.systemDefault()
) {
    val context = LocalContext.current
    val locale = LocalLocale.current.platformLocale
    val is24Hour = DateFormat.is24HourFormat(context)
    val timeFormat = remember(locale, is24Hour) { ReminderTimeFormat(locale, is24Hour) }
    val presetStrings = remember(context) { AndroidReminderPresetStrings(context) }

    val isEditing = mode is ReminderPickerMode.Edit
    val modeKey =
        when (mode) {
            ReminderPickerMode.Add -> "add"
            is ReminderPickerMode.Edit -> "edit:${mode.reminder.id}"
        }
    val initialEpochMs =
        remember(modeKey) {
            val edited =
                (mode as? ReminderPickerMode.Edit)
                    ?.reminder
                    ?.remindAt
                    ?.let(ReminderPresets::instant)
                    ?.takeIf { it.isAfter(now) }
            val fallback = ReminderPresets.inDays(1, DEFAULT_CUSTOM_HOUR, now.atZone(zone)).toInstant()
            (edited ?: fallback).toEpochMilli()
        }

    var custom by rememberSaveable(modeKey) { mutableStateOf(isEditing) }
    var selectedEpochMs by rememberSaveable(modeKey) { mutableLongStateOf(initialEpochMs) }
    var note by rememberSaveable(modeKey) { mutableStateOf("") }

    val selectedInstant = Instant.ofEpochMilli(selectedEpochMs)
    val selectedDateTime = selectedInstant.atZone(zone)
    val showingCustom = custom || isEditing

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(if (isEditing) R.string.reminders_edit_title else R.string.reminders_set_title),
        skipPartiallyExpanded = true,
        modifier = modifier,
        confirm = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (showingCustom) {
                    TextButton(
                        onClick = {
                            val trimmedNote = if (isEditing) null else note.trim().ifEmpty { null }
                            onChoose(selectedInstant, trimmedNote, ReminderOrigin.Custom)
                        },
                        enabled = selectedInstant.isAfter(now),
                        modifier =
                            Modifier
                                .sizeIn(
                                    minWidth = Tokens.Size.minimumHitArea,
                                    minHeight = Tokens.Size.minimumHitArea
                                )
                                .testTag("tasks.reminders.confirm")
                    ) {
                        Text(
                            text =
                                stringResource(
                                    if (isEditing) R.string.reminders_save else R.string.reminders_set_title
                                ),
                            style = Tokens.Typography.label.style,
                            color =
                                if (selectedInstant.isAfter(now)) {
                                    Tokens.Text.tint.color
                                } else {
                                    Tokens.Text.tertiary.color
                                }
                        )
                    }
                }
                IconButton(
                    onClick = onDismiss,
                    modifier =
                        Modifier
                            .sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                            .testTag("tasks.reminders.cancel")
                ) {
                    Icon(
                        imageVector = MemryIcons.close,
                        contentDescription = stringResource(R.string.reminders_close),
                        tint = Tokens.Text.secondary.color
                    )
                }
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
            if (showingCustom) {
                ReminderCustomPage(
                    value = selectedDateTime,
                    now = now,
                    zone = zone,
                    timeFormat = timeFormat,
                    presetStrings = presetStrings,
                    isEditing = isEditing,
                    note = note,
                    onValueChange = { next -> selectedEpochMs = next.toInstant().toEpochMilli() },
                    onNoteChange = { note = it },
                    onBackToPresets = { custom = false }
                )
            } else {
                ReminderPresetsPage(
                    now = now,
                    zone = zone,
                    timeFormat = timeFormat,
                    presetStrings = presetStrings,
                    note = note,
                    onNoteChange = { note = it },
                    onSelectPreset = { preset ->
                        val trimmedNote = note.trim().ifEmpty { null }
                        onChoose(preset.instant, trimmedNote, ReminderOrigin.Preset(preset.id))
                    },
                    onPickCustom = { custom = true }
                )
            }
            Spacer(modifier = Modifier.height(Tokens.Space.medium))
        }
    }
}

@Suppress("LongParameterList", "LongMethod")
@Composable
private fun ReminderPresetsPage(
    now: Instant,
    zone: ZoneId,
    timeFormat: ReminderTimeFormat,
    presetStrings: ReminderPresetStrings,
    note: String,
    onNoteChange: (String) -> Unit,
    onSelectPreset: (ReminderPreset) -> Unit,
    onPickCustom: () -> Unit
) {
    val presets = remember(now, zone, presetStrings) { ReminderPresets.standard(now, zone, presetStrings) }
    Text(
        text = stringResource(R.string.reminders_remind_me),
        style = Tokens.Typography.supporting.style,
        color = Tokens.Text.secondary.color,
        modifier = Modifier.semantics { heading() }
    )
    Column(modifier = Modifier.fillMaxWidth()) {
        presets.forEachIndexed { index, preset ->
            val resolvedText =
                remember(preset.instant, now, zone, timeFormat, presetStrings) {
                    ReminderPresets.text(preset.instant, now, zone, timeFormat, presetStrings)
                }
            Row(
                modifier =
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .clickable(
                            role = Role.Button,
                            onClickLabel = resolvedText,
                            onClick = { onSelectPreset(preset) }
                        )
                        .semantics(mergeDescendants = true) {}
                        .testTag("tasks.reminders.preset.${preset.id}"),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = preset.label,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color,
                    modifier = Modifier.weight(1f)
                )
                preset.detail?.let { detail ->
                    Text(
                        text = detail,
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.secondary.color
                    )
                }
            }
            if (index < presets.lastIndex) {
                HorizontalDivider(color = Tokens.Line.border.color)
            }
        }
    }
    HorizontalDivider(color = Tokens.Line.border.color)
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .clickable(role = Role.Button, onClick = onPickCustom)
                .semantics(mergeDescendants = true) {}
                .testTag("tasks.reminders.pickDateTime"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = MemryIcons.calendar,
            contentDescription = null,
            tint = Tokens.Text.tint.color
        )
        Text(
            text = stringResource(R.string.reminders_pick_date_time),
            style = Tokens.Typography.body.style,
            color = Tokens.Text.tint.color
        )
    }
    OutlinedTextField(
        value = note,
        onValueChange = onNoteChange,
        placeholder = {
            Text(
                text = stringResource(R.string.reminders_note_placeholder),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.tertiary.color
            )
        },
        textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
        minLines = NOTE_MIN_LINES,
        maxLines = NOTE_MAX_LINES,
        modifier = Modifier.fillMaxWidth().testTag("tasks.reminders.note")
    )
}

@Suppress("LongParameterList")
@Composable
private fun ReminderCustomPage(
    value: ZonedDateTime,
    now: Instant,
    zone: ZoneId,
    timeFormat: ReminderTimeFormat,
    presetStrings: ReminderPresetStrings,
    isEditing: Boolean,
    note: String,
    onValueChange: (ZonedDateTime) -> Unit,
    onNoteChange: (String) -> Unit,
    onBackToPresets: () -> Unit
) {
    ReminderDateTimeFields(
        value = value,
        onValueChange = onValueChange,
        earliestDate = now.atZone(zone).toLocalDate(),
        modifier = Modifier.testTag("tasks.reminders.datePicker")
    )
    Text(
        text = ReminderPresets.text(value.toInstant(), now, zone, timeFormat, presetStrings),
        style = Tokens.Typography.caption.style,
        color = Tokens.Text.secondary.color
    )
    if (!isEditing) {
        Text(
            text = stringResource(R.string.reminders_note_label),
            style = Tokens.Typography.supporting.style,
            color = Tokens.Text.secondary.color,
            modifier = Modifier.semantics { heading() }
        )
        OutlinedTextField(
            value = note,
            onValueChange = onNoteChange,
            placeholder = {
                Text(
                    text = stringResource(R.string.reminders_note_hint),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.tertiary.color
                )
            },
            textStyle = Tokens.Typography.body.style.copy(color = Tokens.Text.primary.color),
            minLines = NOTE_MIN_LINES,
            maxLines = NOTE_MAX_LINES,
            modifier = Modifier.fillMaxWidth().testTag("tasks.reminders.customNote")
        )
        TextButton(
            onClick = onBackToPresets,
            modifier =
                Modifier
                    .heightIn(min = Tokens.Size.minimumHitArea)
                    .testTag("tasks.reminders.backToPresets")
        ) {
            Text(
                text = stringResource(R.string.reminders_back_to_presets),
                style = Tokens.Typography.body.style,
                color = Tokens.Text.tint.color
            )
        }
    }
}

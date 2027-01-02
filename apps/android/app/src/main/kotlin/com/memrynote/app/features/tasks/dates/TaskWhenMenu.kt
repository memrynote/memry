package com.memrynote.app.features.tasks.dates

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.DraftReminder
import com.memrynote.app.features.tasks.store.TaskDateSuggestion
import com.memrynote.app.features.tasks.store.TaskDates
import com.memrynote.app.features.tasks.store.TaskRescheduleOption
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.dateSuggestions
import com.memrynote.app.features.tasks.store.rowRescheduleDate
import com.memrynote.core.RepeatRule

private val QUICK_ICON_SIZE = 20.dp

data class TaskWhenActions(
    val date: String?,
    val setDate: (String) -> Unit,
    val removeDate: () -> Unit,
    val rule: RepeatRule?,
    val setRule: (RepeatRule?) -> Unit,
    val setReminder: (DraftReminder) -> Unit,
    val customReminder: () -> Unit,
    val pickDateTime: () -> Unit
)

@Suppress("LongMethod")
@Composable
fun TaskWhenMenuContent(
    store: TasksStore,
    actions: TaskWhenActions,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    val locale = LocalLocale.current.platformLocale
    var repeating by rememberSaveable { mutableStateOf(false) }
    if (repeating) {
        val anchor = TaskDates.parseDay(actions.date) ?: store.clock().toLocalDate()
        val presets = repeatPresets(anchor)
        DropdownMenuItem(text = { Text(stringResource(R.string.tasks_repeat_never)) }, onClick = {
            onDismiss()
            actions.setRule(null)
        })
        for (rule in presets) {
            DropdownMenuItem(text = { Text(presetLabel(rule, anchor)) }, onClick = {
                onDismiss()
                actions.setRule(actions.rule?.takeIf { it.matchesPreset(rule) } ?: rule)
            })
        }
        DropdownMenuItem(text = { Text(stringResource(R.string.tasks_repeat_custom)) }, onClick = {
            onDismiss()
            actions.pickDateTime()
        })
        return
    }
    val reminderPage = remember { mutableStateOf(false) }
    if (reminderPage.value) {
        for (preset in standardReminderPresets()) {
            DropdownMenuItem(
                text = { Text(listOfNotNull(preset.label, preset.detail).joinToString(" · ")) },
                onClick = {
                    onDismiss()
                    actions.setReminder(DraftReminder(preset.instant.toEpochMilli(), preset.id))
                }
            )
        }
        DropdownMenuItem(
            text = { Text(stringResource(R.string.tasks_custom)) },
            onClick = {
                onDismiss()
                actions.customReminder()
            }
        )
        return
    }
    val quickTargets =
        listOf(
            TaskRescheduleOption.TODAY,
            TaskRescheduleOption.TOMORROW,
            TaskRescheduleOption.NEXT_WEEK
        )
    val weekend = store.dateSuggestions().firstOrNull { it.kind == TaskDateSuggestion.Kind.WEEKEND }

    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Space.small, vertical = Tokens.Space.tight),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            for (option in quickTargets) {
                val label = option.title.resolve()
                Column(
                    modifier =
                        Modifier
                            .sizeIn(minWidth = Tokens.Size.minimumHitArea, minHeight = Tokens.Size.minimumHitArea)
                            .clickable(role = Role.Button) {
                                store.rowRescheduleDate(option)?.let(actions.setDate)
                                onDismiss()
                            }
                            .padding(horizontal = Tokens.Space.tight, vertical = Tokens.Space.tight)
                            .semantics(mergeDescendants = true) { contentDescription = label }
                            .testTag("tasks.when.${option.rawValue}"),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)
                ) {
                    Icon(
                        imageVector = rescheduleOptionIcon(option),
                        contentDescription = null,
                        tint = Tokens.Text.primary.color,
                        modifier = Modifier.size(QUICK_ICON_SIZE)
                    )
                    Text(
                        text = label,
                        style = Tokens.Typography.caption.style,
                        color = Tokens.Text.secondary.color,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
        HorizontalDivider(color = Tokens.Line.border.color)
        if (weekend != null) {
            val dayName = TaskDates.shortWeekday(weekend.date, locale)
            DropdownMenuItem(
                text = {
                    Row(
                        modifier = Modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = stringResource(R.string.tasks_when_this_weekend),
                            style = Tokens.Typography.body.style,
                            color = Tokens.Text.primary.color,
                            modifier = Modifier.weight(1f)
                        )
                        Text(
                            text = dayName,
                            style = Tokens.Typography.caption.style,
                            color = Tokens.Text.tertiary.color
                        )
                    }
                },
                onClick = {
                    actions.setDate(weekend.date)
                    onDismiss()
                },
                modifier = Modifier.testTag("tasks.when.weekend")
            )
        }
        DropdownMenuItem(
            text = {
                Text(
                    text = stringResource(R.string.tasks_when_pick_date_time),
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = MemryIcons.calendar,
                    contentDescription = null,
                    tint = Tokens.Text.secondary.color
                )
            },
            onClick = {
                onDismiss()
                actions.pickDateTime()
            },
            modifier = Modifier.testTag("tasks.when.pick")
        )
        DropdownMenuItem(
            text = {
                val label = actions.rule?.let { repeatSummary(it) } ?: stringResource(R.string.tasks_repeat_never)
                Text(stringResource(R.string.tasks_filter_repeat) + " · " + label)
            },
            onClick = { repeating = true },
            modifier = Modifier.testTag("tasks.when.menu.repeat")
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.reminders_remind_me)) },
            leadingIcon = { Icon(MemryIcons.notifications, null) },
            onClick = { reminderPage.value = true }
        )
        if (actions.date != null) {
            HorizontalDivider(color = Tokens.Line.border.color)
            DropdownMenuItem(
                text = {
                    Text(
                        text = stringResource(R.string.tasks_date_remove),
                        style = Tokens.Typography.body.style,
                        color = Tokens.Interaction.destructive.color
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = MemryIcons.eventBusy,
                        contentDescription = null,
                        tint = Tokens.Interaction.destructive.color
                    )
                },
                onClick = {
                    actions.removeDate()
                    onDismiss()
                },
                modifier = Modifier.testTag("tasks.when.remove")
            )
        }
    }
}

@Composable
fun rescheduleOptionIcon(option: TaskRescheduleOption): ImageVector = when (option) {
    TaskRescheduleOption.TODAY -> MemryIcons.sunny
    TaskRescheduleOption.TOMORROW -> MemryIcons.eventUpcoming
    TaskRescheduleOption.NEXT_WEEK -> MemryIcons.calendar
    TaskRescheduleOption.REMOVE_DATE -> MemryIcons.eventBusy
}

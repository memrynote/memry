package com.memrynote.app.features.notes.reminders

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLocale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.page.NoteMenuEntry
import com.memrynote.app.features.notes.page.PageSection
import com.memrynote.app.features.reminders.ReminderDateTimeFields
import com.memrynote.app.features.reminders.ReminderLimitNotices
import com.memrynote.app.features.reminders.ReminderPresets
import com.memrynote.app.seams.LocalNotificationCenter
import com.memrynote.core.ReminderSummary
import java.time.Instant
import java.time.ZoneId

private val ROW_ICON_SIZE = 18.dp
private const val DEFAULT_ADD_HOUR = 9

fun registerNoteRemindersSlots(graph: VaultGraph) {
    graph.notePageSlots.afterBody.add(
        PageSection(
            id = "reminders",
            order = PageSection.ORDER_REMINDERS
        ) { pageStore, _ ->
            val remindersStore = rememberNoteRemindersStore(graph, pageStore.route.id)
            val syncPasses by graph.syncPasses.collectAsStateWithLifecycle()
            LaunchedEffect(remindersStore, syncPasses) {
                remindersStore.load()
            }
            NoteRemindersSlot(
                store = remindersStore,
                center = graph.app.notificationCenter
            )
        }
    )

    graph.notePageSlots.menuReminder.add(
        NoteMenuEntry(id = "reminder") { pageStore, dismiss ->
            if (graph.notesWriter != null) {
                val remindersStore = rememberNoteRemindersStore(graph, pageStore.route.id)
                DropdownMenuItem(
                    text = {
                        Text(
                            text = stringResource(R.string.reminders_note_menu_item),
                            style = Tokens.Typography.body.style,
                            color = Tokens.Text.primary.color
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = MemryIcons.notifications,
                            contentDescription = null,
                            tint = Tokens.Text.primary.color
                        )
                    },
                    onClick = {
                        dismiss()
                        remindersStore.openAdd()
                    },
                    modifier = Modifier.testTag("note.menu.reminder")
                )
            }
        }
    )
}

@Composable
private fun rememberNoteRemindersStore(graph: VaultGraph, noteId: String): NoteRemindersStore =
    graph.screenStore("note-reminders:$noteId") {
        NoteRemindersStore(
            noteId = noteId,
            reader = graph.notesReader,
            writer = graph.notesWriter,
            scheduler = graph.reminderScheduler,
            telemetry = graph.app.telemetry,
            requestSync = graph::requestSync,
            mapping = { graph.app.errorMapping },
            scope = graph.scope
        )
    }

@Composable
fun NoteRemindersSlot(
    store: NoteRemindersStore,
    center: LocalNotificationCenter,
    modifier: Modifier = Modifier,
    nowProvider: () -> Instant = { Instant.now() }
) {
    val live by store.live.collectAsStateWithLifecycle()
    val failure by store.failure.collectAsStateWithLifecycle()
    val adding by store.adding.collectAsStateWithLifecycle()

    if (live.isNotEmpty() || failure != null) {
        NoteRemindersSection(
            reminders = live,
            failure = failure,
            canWrite = store.canWrite,
            onAdd = store::openAdd,
            onDismissReminder = { id -> store.launchAction { dismiss(id) } },
            footer = {
                val scheduler = store.scheduler
                if (scheduler != null) {
                    ReminderLimitNotices(
                        scheduler = scheduler,
                        hasReminders = live.isNotEmpty(),
                        center = center
                    )
                }
            },
            modifier = modifier
        )
    }

    if (adding) {
        NoteReminderAddSheet(
            now = nowProvider(),
            onDismiss = store::closeAdd,
            onAdd = { at ->
                store.closeAdd()
                store.launchAction { add(at) }
            }
        )
    }
}

@Suppress("LongParameterList")
@Composable
fun NoteRemindersSection(
    reminders: List<ReminderSummary>,
    failure: com.memrynote.app.core.UserFacingError?,
    canWrite: Boolean,
    onAdd: () -> Unit,
    onDismissReminder: (String) -> Unit,
    modifier: Modifier = Modifier,
    footer: (@Composable () -> Unit)? = null
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .padding(top = Tokens.Space.medium)
                .testTag("note.reminders.section"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        HorizontalDivider(color = Tokens.Line.border.color)
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = Tokens.Size.minimumHitArea),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.reminders_note_section_title),
                style = Tokens.Typography.heading.style,
                color = Tokens.Text.primary.color,
                modifier = Modifier.weight(1f).semantics { heading() }
            )
            if (canWrite) {
                IconButton(
                    onClick = onAdd,
                    modifier =
                        Modifier
                            .sizeIn(
                                minWidth = Tokens.Size.minimumHitArea,
                                minHeight = Tokens.Size.minimumHitArea
                            )
                            .testTag("note.reminders.add")
                ) {
                    Icon(
                        imageVector = MemryIcons.add,
                        contentDescription = stringResource(R.string.reminders_note_add_title),
                        tint = Tokens.Text.tint.color
                    )
                }
            }
        }
        if (failure != null) {
            ErrorNotice(error = failure)
        }
        for (reminder in reminders) {
            NoteReminderItemRow(
                reminder = reminder,
                canWrite = canWrite,
                onDismiss = { onDismissReminder(reminder.id) }
            )
        }
        footer?.invoke()
    }
}

@Composable
private fun NoteReminderItemRow(
    reminder: ReminderSummary,
    canWrite: Boolean,
    onDismiss: () -> Unit,
    zone: ZoneId = ZoneId.systemDefault()
) {
    val locale = LocalLocale.current.platformLocale
    val title = reminder.title?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.reminders_notification_default)
    val detail =
        if (reminder.remindAt.isEmpty()) {
            stringResource(R.string.reminders_note_anchored_date)
        } else {
            NoteInstants.label(reminder.remindAt, zone = zone, locale = locale)
        }
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = Tokens.Size.minimumHitArea)
                .testTag("note.reminders.row.${reminder.id}"),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.weight(1f).semantics(mergeDescendants = true) {},
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = MemryIcons.notifications,
                contentDescription = null,
                tint = Tokens.Task.tokenTag.color,
                modifier = Modifier.size(ROW_ICON_SIZE)
            )
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.tight)) {
                Text(
                    text = title,
                    style = Tokens.Typography.body.style,
                    color = Tokens.Text.primary.color
                )
                Text(
                    text = detail,
                    style = Tokens.Typography.caption.style,
                    color = Tokens.Text.secondary.color
                )
            }
        }
        if (canWrite) {
            TextButton(
                onClick = onDismiss,
                modifier =
                    Modifier
                        .heightIn(min = Tokens.Size.minimumHitArea)
                        .testTag("note.reminders.dismiss.${reminder.id}")
            ) {
                Text(
                    text = stringResource(R.string.reminders_note_dismiss),
                    style = Tokens.Typography.label.style,
                    color = Tokens.Text.tint.color
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Suppress("LongMethod")
@Composable
fun NoteReminderAddSheet(
    now: Instant,
    onDismiss: () -> Unit,
    onAdd: (Instant) -> Unit,
    modifier: Modifier = Modifier,
    zone: ZoneId = ZoneId.systemDefault()
) {
    val initialEpochMs =
        remember {
            ReminderPresets.inDays(1, DEFAULT_ADD_HOUR, now.atZone(zone)).toInstant().toEpochMilli()
        }
    var selectedEpochMs by rememberSaveable { mutableLongStateOf(initialEpochMs) }
    val selectedInstant = Instant.ofEpochMilli(selectedEpochMs)
    val canConfirm = selectedInstant.isAfter(now)

    MemrySheet(
        onDismissRequest = onDismiss,
        title = stringResource(R.string.reminders_note_add_title),
        skipPartiallyExpanded = true,
        modifier = modifier,
        confirm = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(
                    onClick = onDismiss,
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("note.reminders.addCancel")
                ) {
                    Text(
                        text = stringResource(R.string.reminders_cancel),
                        style = Tokens.Typography.label.style,
                        color = Tokens.Text.secondary.color
                    )
                }
                TextButton(
                    onClick = { onAdd(selectedInstant) },
                    enabled = canConfirm,
                    modifier =
                        Modifier
                            .heightIn(min = Tokens.Size.minimumHitArea)
                            .testTag("note.reminders.addConfirm")
                ) {
                    Text(
                        text = stringResource(R.string.reminders_note_add_button),
                        style = Tokens.Typography.label.style,
                        color = if (canConfirm) Tokens.Text.tint.color else Tokens.Text.tertiary.color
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
                    .padding(horizontal = Tokens.Space.screenInline, vertical = Tokens.Space.small)
        ) {
            ReminderDateTimeFields(
                value = selectedInstant.atZone(zone),
                onValueChange = { next -> selectedEpochMs = next.toInstant().toEpochMilli() },
                earliestDate = now.atZone(zone).toLocalDate(),
                dateLabel = stringResource(R.string.reminders_note_remind_me_at)
            )
            Spacer(modifier = Modifier.height(Tokens.Space.medium))
        }
    }
}

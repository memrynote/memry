package com.memrynote.app.features.reminders

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.reminders.NoteReminderAddSheet
import com.memrynote.app.features.notes.reminders.NoteRemindersSection
import com.memrynote.app.seams.ReminderAuthorization
import com.memrynote.core.ReminderItem
import com.memrynote.core.ReminderSummary
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReminderPickerAndNoteRemindersUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val fixedNow = Instant.parse("2026-09-24T10:00:00.000Z")

    @Test
    fun reminderPickerAddChoosesPresetWithNoteAndCustomSwitchesPages() {
        var chosenInstant: Instant? = null
        var chosenNote: String? = null
        var chosenOrigin: ReminderOrigin? = null

        composeRule.setContent {
            MemryTheme {
                ReminderPickerSheet(
                    mode = ReminderPickerMode.Add,
                    now = fixedNow,
                    onChoose = { instant, note, origin ->
                        chosenInstant = instant
                        chosenNote = note
                        chosenOrigin = origin
                    },
                    onDismiss = {},
                    zone = ZoneOffset.UTC
                )
            }
        }

        composeRule.onNodeWithTag("tasks.reminders.preset.later-today").assertIsDisplayed()
        composeRule.onNodeWithTag("tasks.reminders.preset.tomorrow").assertIsDisplayed()
        composeRule.onNodeWithTag("tasks.reminders.pickDateTime").assertIsDisplayed()

        // Switch to custom and back to presets.
        composeRule.onNodeWithTag("tasks.reminders.pickDateTime").performClick()
        composeRule.onNodeWithTag("tasks.reminders.datePicker").assertIsDisplayed()
        composeRule.onNodeWithTag("tasks.reminders.confirm").assertIsEnabled()
        composeRule.onNodeWithTag("tasks.reminders.backToPresets").performClick()

        // Type optional note and pick Tomorrow preset.
        composeRule.onNodeWithTag("tasks.reminders.note").performTextInput("Bring documents")
        composeRule.onNodeWithTag("tasks.reminders.preset.tomorrow").performClick()

        assertEquals(ReminderOrigin.Preset("tomorrow"), chosenOrigin)
        assertEquals("Bring documents", chosenNote)
        assertTrue(chosenInstant?.isAfter(fixedNow) == true)
    }

    @Test
    fun reminderPickerEditOpensOnCustomAndConfirmsWithNullNote() {
        var chosenOrigin: ReminderOrigin? = null
        var chosenNote: String? = "sentinel"
        val existing =
            ReminderItem(
                id = "rem-1",
                targetType = "task",
                targetId = "task-1",
                remindAt = "2026-09-26T14:00:00.000Z",
                title = null,
                note = "Existing",
                status = "pending",
                snoozedUntil = null
            )

        composeRule.setContent {
            MemryTheme {
                ReminderPickerSheet(
                    mode = ReminderPickerMode.Edit(existing),
                    now = fixedNow,
                    onChoose = { _, note, origin ->
                        chosenNote = note
                        chosenOrigin = origin
                    },
                    onDismiss = {},
                    zone = ZoneOffset.UTC
                )
            }
        }

        composeRule.onNodeWithTag("tasks.reminders.datePicker").assertIsDisplayed()
        composeRule.onNodeWithTag("tasks.reminders.confirm").assertIsEnabled().performClick()
        assertEquals(ReminderOrigin.Custom, chosenOrigin)
        assertEquals(null, chosenNote)
    }

    @Test
    fun limitNoticesShowDeniedExactAlarmsAndWindowLimitStates() {
        var openedSettings = 0
        var openedExact = 0

        composeRule.setContent {
            MemryTheme {
                ReminderLimitNoticesContent(
                    authorization = ReminderAuthorization.DENIED,
                    exactAlarmsAllowed = false,
                    beyondWindow = 3,
                    hasReminders = true,
                    onOpenNotificationSettings = { openedSettings += 1 },
                    onOpenExactAlarmSettings = { openedExact += 1 }
                )
            }
        }

        composeRule.onNodeWithTag("tasks.reminders.openSettings").assertIsDisplayed().performClick()
        composeRule.onNodeWithTag("tasks.reminders.windowLimit").assertIsDisplayed()
        assertEquals(1, openedSettings)
        assertEquals(0, openedExact)
    }

    @Test
    fun noteRemindersSectionAndAddSheetRenderAnchoredDateAndDismiss() {
        var dismissedId: String? = null
        var addedInstant: Instant? = null
        val reminders =
            listOf(
                ReminderSummary(
                    id = "r-date",
                    targetType = "note_date",
                    targetId = "note-1",
                    remindAt = "",
                    title = "Follow up",
                    status = "pending",
                    snoozedUntil = null
                )
            )

        composeRule.setContent {
            MemryTheme {
                NoteRemindersSection(
                    reminders = reminders,
                    failure = null,
                    canWrite = true,
                    onAdd = {},
                    onDismissReminder = { dismissedId = it }
                )
                NoteReminderAddSheet(
                    now = fixedNow,
                    onDismiss = {},
                    onAdd = { addedInstant = it },
                    zone = ZoneOffset.UTC
                )
            }
        }

        composeRule.onNodeWithTag("note.reminders.section").assertIsDisplayed()
        composeRule.onNodeWithText("Set by a date in this note").assertIsDisplayed()
        composeRule.onNodeWithTag("note.reminders.dismiss.r-date").performClick()
        assertEquals("r-date", dismissedId)

        composeRule.onNodeWithTag("note.reminders.addConfirm").assertIsEnabled().performClick()
        assertTrue(addedInstant?.isAfter(fixedNow) == true)
    }
}

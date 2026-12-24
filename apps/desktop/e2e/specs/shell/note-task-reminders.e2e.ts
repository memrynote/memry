// A note and a task each take a reminder from their own bell, the inbox reminders panel lists
// both under Upcoming, and a row there opens its target: the note in a tab, the task in its
// detail drawer. Removing the note's reminder from its picker takes it off the panel. Each
// reminder is read back over `reminder_get_for_target`, the command the renderer's reminder
// hooks call, so the count is the app's answer and not a rendering artifact.
// Ported from Electron's T560 reminder cases and the deep-link case of `integration.e2e.ts`
// (:290-345, :461), which clicked through optional selectors and asserted `true`.
import {
  SELECTORS,
  showAllTasksScope,
  waitForAppReady,
  navigateTo
} from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { createNote, openFromSidebar } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb, uniqueLabel } from '../tasks/task-specs'

const PICKER = '[data-slot="picker-content"]'
const DRAWER = 'aside[aria-label="Task details"][data-state="open"]'
const INBOX_PANEL = '[data-inbox-scroll]'

async function pendingReminders(
  page: Page,
  targetType: 'note' | 'task',
  targetId: string
): Promise<string[]> {
  const rows = await invoke<{ id: string; status: string }[]>(page, 'reminder_get_for_target', {
    input: { targetType, targetId }
  })
  return rows.filter((row) => row.status === 'pending').map((row) => row.id)
}

async function pickTomorrow(page: Page): Promise<void> {
  const picker = page.locator(PICKER)
  await expect(picker).toBeVisible()
  await picker.getByRole('option', { name: /^Tomorrow/ }).click()
  await expect(picker).toHaveCount(0)
}

/**
 * The inbox's alarm toggle keeps its state per tab, so a fresh inbox tab starts it closed. The
 * toggle is found by its title: once a reminder is pending, its count badge is the button's
 * accessible name.
 */
async function openRemindersPanel(page: Page): Promise<void> {
  await navigateTo(page, 'inbox')
  const show = page.locator('button[title^="Show snoozed items"]')
  const hide = page.locator('button[title="Hide snoozed items"]')
  await expect
    .poll(async () => (await show.count()) + (await hide.count()), { timeout: 15_000 })
    .toBe(1)
  if ((await hide.count()) === 0) await show.click()
  await expect(hide).toBeVisible()
  await expect(page.locator(INBOX_PANEL).getByRole('button', { name: /^Upcoming/ })).toBeVisible()
}

const panelRow = (page: Page, title: string) =>
  page.locator(INBOX_PANEL).getByRole('button', { name: title })

test.describe('note and task reminders reach the inbox panel', () => {
  test('both bells set a reminder, the panel opens each target, and removal clears it', async ({
    page
  }) => {
    await appReady(page)
    await waitForAppReady(page)

    const noteTitle = uniqueLabel('Reminder note')
    const taskTitle = uniqueLabel('Reminder task')
    const note = await createNote(page, { title: noteTitle, content: 'Remind me about this.' })
    const taskId = await createTaskInDb(page, taskTitle)

    // Note bell: the toolbar alarm clock, named by its title.
    await openFromSidebar(page, note)
    await page.getByRole('button', { name: /^Set reminder$/ }).click()
    await pickTomorrow(page)
    await expect.poll(async () => (await pendingReminders(page, 'note', note.id)).length).toBe(1)
    await expect(page.getByRole('button', { name: /^Reminder set$/ })).toBeVisible()

    // Task bell: the reminder row of the task's detail drawer.
    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await page.locator(SELECTORS.taskItem).filter({ hasText: taskTitle }).first().click()
    const drawer = page.locator(DRAWER)
    await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(taskTitle)
    await drawer.getByRole('button', { name: /^Set reminder$/ }).click()
    await pickTomorrow(page)
    await expect.poll(async () => (await pendingReminders(page, 'task', taskId)).length).toBe(1)
    await expect(drawer.getByRole('button', { name: /^Reminder: / })).toBeVisible()
    // Closed here, so the drawer the panel row shows below is one that row opened.
    await drawer.getByRole('button', { name: 'Close task details' }).click()
    await expect(drawer).toHaveCount(0)

    await openRemindersPanel(page)
    await expect(panelRow(page, noteTitle)).toHaveCount(1)
    await expect(panelRow(page, taskTitle)).toHaveCount(1)

    await panelRow(page, noteTitle).click()
    await expect(page.locator(SELECTORS.activeTab)).toContainText(noteTitle, { timeout: 10_000 })
    await expect(page.getByRole('button', { name: /^Reminder set$/ })).toBeVisible()

    await openRemindersPanel(page)
    await panelRow(page, taskTitle).click()
    await expect(page.locator(SELECTORS.activeTab)).toContainText(taskTitle, { timeout: 10_000 })
    await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(taskTitle)

    // Remove the note's reminder from its own picker.
    await openRemindersPanel(page)
    await panelRow(page, noteTitle).click()
    await expect(page.locator(SELECTORS.activeTab)).toContainText(noteTitle, { timeout: 10_000 })
    await page.getByRole('button', { name: /^Reminder set$/ }).click()
    const picker = page.locator(PICKER)
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: 'Delete reminder' }).click()
    await expect.poll(async () => (await pendingReminders(page, 'note', note.id)).length).toBe(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: /^Set reminder$/ })).toBeVisible()

    await openRemindersPanel(page)
    await expect(panelRow(page, noteTitle)).toHaveCount(0)
    await expect(panelRow(page, taskTitle)).toHaveCount(1)
    expect(await pendingReminders(page, 'task', taskId)).toHaveLength(1)
  })
})

// The inbox detail panel turns a text capture into a task, an event or a reminder
// (`components/inbox-detail/convert-actions.tsx`, the same form as Electron's
// `apps/desktop/src/renderer/src/components/inbox-detail/convert-actions.tsx:165-230`). Electron's
// T558 cases (`apps/desktop/tests/e2e/integration.e2e.ts:33-130`) only reach the note filing and
// pass whether or not anything converts. These drive the real form for the other three targets and
// read the result back over the commands the renderer calls (`tasks_list`,
// `reminder_get_for_target`, `calendar_get_range`, `reminder_list`, `inbox_list`), so each check
// is the app's own answer.
import { dismissFirstRunOnboarding, navigateTo } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface Captured {
  success: boolean
  item: { id: string } | null
  error?: string | null
}

const uniqueTitle = (label: string): string =>
  `E2E convert ${label} ${Math.random().toString(36).slice(2, 8)}`

/** A text capture, stored by `inbox_capture_text` as the capture bar stores it. */
async function captureText(page: Page, title: string): Promise<string> {
  const captured = await invoke<Captured>(page, 'inbox_capture_text', {
    input: { title, content: `${title} body`, force: true, source: 'api' }
  })
  if (!captured.success || !captured.item) {
    throw new Error(`inbox_capture_text failed: ${captured.error ?? 'no item'}`)
  }
  return captured.item.id
}

async function inboxIds(page: Page): Promise<string[]> {
  const result = await invoke<{ items: { id: string }[] }>(page, 'inbox_list', {
    input: { limit: 200 }
  })
  return result.items.map((item) => item.id)
}

const inboxRow = (page: Page, id: string): Locator =>
  page.locator(`[role="listitem"][data-item-id="${id}"]`)

/** Opens the capture's detail panel on the Inbox page and picks what it becomes. */
async function openConvertForm(
  page: Page,
  id: string,
  type: 'Task' | 'Event' | 'Reminder'
): Promise<Locator> {
  await dismissFirstRunOnboarding(page)
  await navigateTo(page, 'inbox')
  const row = inboxRow(page, id)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.click()
  const panel = page.locator('[data-testid="inbox-detail-panel"][data-state="open"]')
  await expect(panel).toBeVisible()
  const typeRadio = panel.getByRole('radio', { name: type, exact: true })
  await typeRadio.click()
  await expect(typeRadio).toHaveAttribute('aria-checked', 'true')
  return panel
}

/** The toast, the row leaving the list, and `inbox_list` no longer holding the capture. */
async function expectConverted(page: Page, id: string, target: string): Promise<void> {
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: `Converted to ${target}` })
  ).toBeVisible()
  await expect(inboxRow(page, id)).toHaveCount(0)
  await expect.poll(async () => (await inboxIds(page)).includes(id)).toBe(false)
}

/** The local `YYYY-MM-DD` of tomorrow, and tomorrow at `hours`:00 as an epoch, in the renderer's zone. */
async function tomorrowAt(page: Page, hours: number): Promise<{ date: string; at: number }> {
  return page.evaluate((h: number) => {
    const day = new Date()
    day.setDate(day.getDate() + 1)
    day.setHours(h, 0, 0, 0)
    const pad = (value: number): string => String(value).padStart(2, '0')
    return {
      date: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
      at: day.getTime()
    }
  }, hours)
}

/** The open popover (Radix popper), where the date and reminder pickers render. */
const popover = (page: Page): Locator => page.locator('[data-radix-popper-content-wrapper]').last()

test.describe('inbox detail panel conversions', () => {
  test('a text capture becomes a task with its priority, due date, default project and reminder', async ({
    page
  }) => {
    await appReady(page)
    const title = uniqueTitle('task')
    const id = await captureText(page, title)
    const panel = await openConvertForm(page, id, 'Task')

    await panel.getByRole('button', { name: /^Priority: / }).click()
    await page
      .locator('[data-slot="picker-content"]')
      .getByRole('option', { name: /^High/ })
      .click()
    await expect(panel.getByRole('button', { name: /^Priority: High/ })).toBeVisible()

    await panel.getByRole('button', { name: /^Due .*\. Change due date$/ }).click()
    await popover(page)
      .getByRole('button', { name: /^Tomorrow/ })
      .click()
    await expect(panel.getByRole('button', { name: /^Due No date\./ })).toHaveCount(0)

    await panel.getByRole('button', { name: 'Set reminder', exact: true }).click()
    await page
      .locator('[data-slot="picker-content"]')
      .getByRole('option', { name: /^Next Week/ })
      .click()
    await expect(panel.getByRole('button', { name: 'Set reminder', exact: true })).toHaveCount(0)

    await panel.getByRole('button', { name: 'Add task', exact: true }).click()
    await expectConverted(page, id, 'Task')

    const { projects } = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
      page,
      'tasks_project_list'
    )
    const inboxProject = projects.find((project) => project.isInbox)
    expect(inboxProject).toBeDefined()

    const { tasks } = await invoke<{
      tasks: {
        id: string
        title: string
        priority: number
        dueDate: string | null
        projectId: string
      }[]
    }>(page, 'tasks_list', { input: { includeCompleted: true, includeArchived: true } })
    const made = tasks.filter((task) => task.title === title)
    expect(made).toHaveLength(1)
    const { date } = await tomorrowAt(page, 0)
    expect(made[0]).toMatchObject({ priority: 3, dueDate: date, projectId: inboxProject?.id })

    const reminders = await invoke<{ remindAt: string; status: string }[]>(
      page,
      'reminder_get_for_target',
      { input: { targetType: 'task', targetId: made[0].id } }
    )
    expect(reminders).toHaveLength(1)
    expect(reminders[0].status).toBe('pending')
    // "Next Week" is the coming Monday at 09:00 (reminder-presets.ts `getNextMonday`).
    const when = await page.evaluate((iso: string) => {
      const at = new Date(iso)
      return {
        weekday: at.getDay(),
        hours: at.getHours(),
        minutes: at.getMinutes(),
        future: at > new Date()
      }
    }, reminders[0].remindAt)
    expect(when).toEqual({ weekday: 1, hours: 9, minutes: 0, future: true })
  })

  test('a text capture becomes an event on its day from 09:00 to 10:00', async ({ page }) => {
    await appReady(page)
    const title = uniqueTitle('event')
    const id = await captureText(page, title)
    const panel = await openConvertForm(page, id, 'Event')

    const addEvent = panel.getByRole('button', { name: 'Add event', exact: true })
    await expect(addEvent).toBeDisabled()
    await panel.getByRole('button', { name: 'Date', exact: true }).click()
    await popover(page)
      .getByRole('button', { name: /^Tomorrow/ })
      .click()
    await expect(panel.getByLabel('Start')).toHaveValue('09:00')
    await expect(panel.getByLabel('End')).toHaveValue('10:00')
    await addEvent.click()
    await expectConverted(page, id, 'Event')

    const start = await tomorrowAt(page, 9)
    const end = await tomorrowAt(page, 10)
    const dayStart = await tomorrowAt(page, 0)
    const range = await invoke<{
      items: { title: string; startAt: string; endAt: string | null; isAllDay: boolean }[]
    }>(page, 'calendar_get_range', {
      input: {
        startAt: new Date(dayStart.at).toISOString(),
        endAt: new Date(dayStart.at + 24 * 60 * 60 * 1000).toISOString()
      }
    })
    const events = range.items.filter((item) => item.title === title)
    expect(events).toHaveLength(1)
    expect({
      start: Date.parse(events[0].startAt),
      end: events[0].endAt === null ? null : Date.parse(events[0].endAt),
      isAllDay: events[0].isAllDay
    }).toEqual({ start: start.at, end: end.at, isAllDay: false })
  })

  test('a text capture becomes a reminder at the preset time', async ({ page }) => {
    await appReady(page)
    const title = uniqueTitle('reminder')
    const id = await captureText(page, title)
    const panel = await openConvertForm(page, id, 'Reminder')

    const setReminder = panel.getByRole('button', { name: 'Set reminder', exact: true })
    await expect(setReminder).toBeDisabled()
    const tomorrow = panel
      .getByRole('group', { name: 'Remind me at' })
      .getByRole('button', { name: 'Tomorrow', exact: true })
    await tomorrow.click()
    await expect(tomorrow).toHaveAttribute('aria-pressed', 'true')
    await setReminder.click()
    await expectConverted(page, id, 'Reminder')

    const { reminders } = await invoke<{
      reminders: { title: string | null; remindAt: string; status: string; targetType: string }[]
    }>(page, 'reminder_list', { input: {} })
    const made = reminders.filter((reminder) => reminder.title === title)
    expect(made).toHaveLength(1)
    // "Tomorrow" is tomorrow at 09:00 (reminder-presets.ts `getTomorrow`).
    const { at } = await tomorrowAt(page, 9)
    expect({
      at: Date.parse(made[0].remindAt),
      status: made[0].status,
      targetType: made[0].targetType
    }).toEqual({ at, status: 'pending', targetType: 'note' })
  })
})

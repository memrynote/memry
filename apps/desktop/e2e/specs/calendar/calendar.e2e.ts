// The Calendar workspace over a seeded projection, ported from Electron's
// `tests/e2e/calendar.e2e.ts` (Step 29, #3546). `e2e_seed_calendar_projection` seeds today with
// a due task, a journal reminder, a snoozed capture and an imported Google event, the four kinds
// the projection merges; the views, the event editor and the journal day panel read them back.
// Once 11:00 or 15:30 is less than 10 minutes away, the reminder and the snooze land 10 minutes
// from now instead, capped at 23:59 of the day, since both owners refuse a past time
// (`calendar_seed::ahead`).
import type { Page } from '../../harness/pw-compat/page'
import { ensureDayPanelOpen, waitForAppReady } from '../../harness/app-helpers'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { invokeTest } from '../../harness/invoke-test'
import { vaultOpen } from '../../harness/notes'
import { expect, test as base } from '../../harness/test'

interface SeededCalendarData {
  day: string
  importedTitle: string
  taskTitle: string
  reminderTitle: string
  snoozeTitle: string
}

function toIsoDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function getSeededCalendarData(): SeededCalendarData {
  return {
    day: toIsoDay(new Date()),
    importedTitle: 'Imported customer call',
    taskTitle: 'Due launch brief',
    reminderTitle: 'Medication reminder',
    snoozeTitle: 'Review investor email'
  }
}

async function openCalendarWorkspace(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  await expect(page.getByTestId('calendar-page')).toBeVisible()
}

/** Each case starts on a ready vault holding the seed, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ app, page }, use) => {
    await vaultOpen(page)
    await waitForAppReady(page)
    await invokeTest(app, 'e2e_seed_calendar_projection', { input: getSeededCalendarData() })
    await use(page)
  }
})

/**
 * A case runs at most `TEST_TIMEOUT_MS` after this hook, and a seeded reminder or snooze lands
 * no earlier than the sooner of 23:59 and 10 minutes after the seed. With this much of the day left, the case
 * ends before 23:58: nothing it seeded fires or resurfaces, and midnight never moves the views
 * off the seeded day. With less left, the case starts after midnight.
 */
const DAY_ROOM_MS = TEST_TIMEOUT_MS + 2 * 60_000

test.describe('Calendar milestone e2e', () => {
  test.beforeEach(async function (this: Mocha.Context) {
    await waitForRoomInDay(DAY_ROOM_MS, (ms) => this.timeout(ms))
  })

  test('opens the Calendar workspace, switches views, renders projected items, and creates/edits a Memry event', async ({
    page
  }) => {
    const eventTitle = `Calendar QA Event ${Date.now()}`
    const renamedEventTitle = `${eventTitle} Renamed`
    const calendarPage = page.getByTestId('calendar-page')

    await openCalendarWorkspace(page)

    await calendarPage.getByRole('button', { name: 'Day', exact: true }).click()
    await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'day')
    await expect(
      calendarPage.getByRole('button', { name: /Imported customer call/i }).first()
    ).toBeVisible()
    await expect(
      calendarPage.getByRole('button', { name: /Due launch brief/i }).first()
    ).toBeVisible()
    await expect(
      calendarPage.getByRole('button', { name: /Medication reminder/i }).first()
    ).toBeVisible()
    await expect(
      calendarPage.getByRole('button', { name: /Review investor email/i }).first()
    ).toBeVisible()

    await calendarPage.getByRole('button', { name: 'Week', exact: true }).click()
    await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'week')

    await calendarPage.getByRole('button', { name: 'Month', exact: true }).click()
    await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'month')

    await calendarPage.getByRole('button', { name: 'Year', exact: true }).click()
    await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'year')

    await calendarPage.getByRole('button', { name: 'Day', exact: true }).click()
    await calendarPage.getByRole('button', { name: /Create event|New Event/i }).click()
    const popover = page.getByTestId('event-edit-popover')
    await expect(popover).toBeVisible()

    await popover.getByPlaceholder('New Event').fill(eventTitle)
    await popover.getByTestId('event-edit-save').click()
    await expect(
      calendarPage.getByRole('button', { name: new RegExp(eventTitle) }).first()
    ).toBeVisible()

    await calendarPage
      .getByRole('button', { name: new RegExp(eventTitle) })
      .first()
      .click()
    await expect(popover).toHaveAttribute('aria-label', 'Edit calendar event')
    await popover.getByPlaceholder('New Event').fill(renamedEventTitle)
    await popover.getByTestId('event-edit-save').click()
    await expect(
      calendarPage.getByRole('button', { name: new RegExp(renamedEventTitle) }).first()
    ).toBeVisible()
  })

  test('shows the same projection in the global journal day panel', async ({ page }) => {
    await openCalendarWorkspace(page)

    await ensureDayPanelOpen(page)
    const dayPanel = page.locator('[data-slot="day-panel-inner"]')
    const importedEvent = dayPanel.getByText('Imported customer call')
    await importedEvent.scrollIntoViewIfNeeded()

    await expect(importedEvent).toBeVisible()
    await expect(dayPanel.getByText('Review investor email')).toBeVisible()
  })
})

// Clicking a snoozed capture on the calendar's day grid, ported from Electron's
// `tests/e2e/calendar-inbox-snooze-click.e2e.ts:58-97`. `e2e_seed_calendar_projection` seeds
// today's snoozed capture ("Review investor email"), and its chip opens
// `calendar-inbox-snooze-popover` (`components/calendar/calendar-inbox-snooze-popover.tsx`) with
// Open in inbox, Unsnooze now and Reschedule. The seed lands the snooze at 15:30, or 10 minutes
// from now once that is closer than 10 minutes (`calendar_seed::ahead`).
import type { Page } from '../../harness/pw-compat/page'
import { waitForAppReady } from '../../harness/app-helpers'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { invokeTest } from '../../harness/invoke-test'
import { vaultOpen } from '../../harness/notes'
import { expect, test as base } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface SeededCalendarData {
  day: string
  importedTitle: string
  taskTitle: string
  reminderTitle: string
  snoozeTitle: string
}

/** The fields of `inbox:getSnoozed`'s `InboxItem` this spec reads. */
interface SnoozedItem {
  id: string
  title: string
}

const SNOOZE_TITLE = 'Review investor email'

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
    snoozeTitle: SNOOZE_TITLE
  }
}

const snoozedIds = async (page: Page): Promise<string[]> =>
  (await invoke<SnoozedItem[]>(page, 'inbox_get_snoozed')).map((item) => item.id)

/** The id of the seeded snoozed capture. */
async function seededSnoozeId(page: Page): Promise<string> {
  const items = await invoke<SnoozedItem[]>(page, 'inbox_get_snoozed')
  const ids = items.filter((item) => item.title === SNOOZE_TITLE).map((item) => item.id)
  expect(ids).toHaveLength(1)
  return ids[0]
}

async function openDayView(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  await expect(page.getByTestId('calendar-page')).toBeVisible()
  await page.getByTestId('calendar-page').getByRole('button', { name: 'Day', exact: true }).click()
  await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'day')
}

const chips = (page: Page) =>
  page.getByTestId('calendar-page').getByRole('button', { name: /Review investor email/i })

/** Each case starts on a ready vault holding the seed, as Electron's `seedAndOpenDay` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ app, page }, use) => {
    await vaultOpen(page)
    await waitForAppReady(page)
    await invokeTest(app, 'e2e_seed_calendar_projection', { input: getSeededCalendarData() })
    await openDayView(page)
    await use(page)
  }
})

/**
 * A case runs at most `TEST_TIMEOUT_MS` after this hook, and the seeded snooze lands no earlier
 * than the sooner of 23:59 and 10 minutes after the seed. With this much of the day left, the
 * snooze never resurfaces mid-case and midnight never moves the day view off the seeded day.
 */
const DAY_ROOM_MS = TEST_TIMEOUT_MS + 2 * 60_000

test.describe('Calendar: snoozed inbox item click', () => {
  test.beforeEach(async function (this: Mocha.Context) {
    await waitForRoomInDay(DAY_ROOM_MS, (ms) => this.timeout(ms))
  })

  test('opens popover with three actions and dismisses on Escape', async ({ page }) => {
    const chip = chips(page).first()
    await expect(chip).toBeVisible()
    await chip.click()

    const popover = page.getByTestId('calendar-inbox-snooze-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByRole('button', { name: /open in inbox/i })).toBeVisible()
    await expect(popover.getByRole('button', { name: /unsnooze now/i })).toBeVisible()
    await expect(popover.getByRole('button', { name: /reschedule/i })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
  })

  test('Unsnooze now removes the chip from the calendar', async ({ page }) => {
    const id = await seededSnoozeId(page)
    await chips(page).first().click()

    const popover = page.getByTestId('calendar-inbox-snooze-popover')
    await expect(popover).toBeVisible()
    await popover.getByRole('button', { name: /unsnooze now/i }).click()

    await expect(popover).toBeHidden()
    await expect(chips(page)).toHaveCount(0, { timeout: 5_000 })
    await expect.poll(async () => (await snoozedIds(page)).includes(id)).toBe(false)

    // The capture is back in the inbox (`inbox:list` without snoozed items). Read through the
    // command: the renderer's inbox list cache is not invalidated by this unsnooze, in Electron
    // too (`pages/calendar.tsx` invalidates only the calendar range).
    const listed = await invoke<{ items: { id: string }[] }>(page, 'inbox_list')
    expect(listed.items.map((item) => item.id)).toContain(id)
  })

  test('Open in inbox opens the detail panel for the snoozed item', async ({ page }) => {
    const calendarPage = page.getByTestId('calendar-page')
    await chips(page).first().click()

    const popover = page.getByTestId('calendar-inbox-snooze-popover')
    await expect(popover).toBeVisible()
    await popover.getByRole('button', { name: /open in inbox/i }).click()

    // Inbox is a singleton tab; activating it tears down the calendar surface.
    await expect(calendarPage).toBeHidden()

    const detailPanel = page.getByTestId('inbox-detail-panel')
    await expect(detailPanel).toHaveAttribute('data-state', 'open')
    await expect(detailPanel.getByText('Seeded snoozed inbox item').first()).toBeVisible()
  })
})

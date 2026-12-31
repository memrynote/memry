// The Calendar cases of Electron's `tests/e2e/calendar-comprehensive.e2e.ts` that
// `calendar.e2e.ts`, `calendar-marquee.e2e.ts` and `calendar-week-scroll.e2e.ts` do not cover: the
// year view's double-click drill-down, period navigation, the source filters, the toolbar "+"
// editor (timed and all-day events, the empty-title guard, closing without saving) and renaming a
// saved event. It adds the week start set in Settings for the Month and Week views (#3546), which
// Electron's spec has no case for: Electron's Week view scrolls day by day from today. Each case starts on the projection `e2e_seed_calendar_projection` seeds for today:
// a due task, a journal reminder, a snoozed capture and an imported Google event.
import type { Page } from '../../harness/pw-compat/page'
import { waitForAppReady } from '../../harness/app-helpers'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { invokeTest } from '../../harness/invoke-test'
import { vaultOpen } from '../../harness/notes'
import { expect, test as base } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb } from '../tasks/task-specs'

function toIsoDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const SEED = {
  importedTitle: 'Imported customer call',
  taskTitle: 'Due launch brief',
  reminderTitle: 'Medication reminder',
  snoozeTitle: 'Review investor email'
}

/** Each case starts on a ready vault holding today's seed, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ app, page }, use) => {
    await vaultOpen(page)
    await waitForAppReady(page)
    await invokeTest(app, 'e2e_seed_calendar_projection', {
      input: { day: toIsoDay(new Date()), ...SEED }
    })
    await use(page)
  }
})

/** Room for one case plus the seed before midnight, as in `calendar.e2e.ts`. */
const DAY_ROOM_MS = TEST_TIMEOUT_MS + 2 * 60_000

const root = (page: Page) => page.getByTestId('calendar-page')
const view = (page: Page) => page.getByTestId('calendar-view')
const popover = (page: Page) => page.getByTestId('event-edit-popover')
const titleInput = (page: Page) => popover(page).getByPlaceholder('New Event')
const chip = (page: Page, title: string | RegExp) =>
  root(page).getByRole('button', { name: typeof title === 'string' ? new RegExp(title) : title })

/**
 * The Google refresh button renders once the seed's imported calendar is read, and its width moves
 * the view switcher left: a click aimed at a view before then lands on its right-hand neighbour
 * (Windows runs ended on "timeline" after Year and "year" after Month).
 */
async function openCalendar(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  await expect(root(page)).toBeVisible()
  await expect(
    root(page).getByRole('button', { name: 'Refresh Google calendars', exact: true })
  ).toBeVisible()
}

interface ViewClickProbe {
  before: string
  clicks: string[]
  events: string[]
}

/**
 * A failed switch logs what the click reached: the window's focus and visibility before it, the
 * button each click event hit, and the window's blur, focus and visibility changes meanwhile.
 */
async function switchView(page: Page, name: 'Day' | 'Week' | 'Month' | 'Year'): Promise<void> {
  await page.evaluate(() => {
    const state = (): string =>
      `focus=${document.hasFocus()} visibility=${document.visibilityState}`
    const slot = window as unknown as { __viewProbe?: { probe: ViewClickProbe; stop: () => void } }
    slot.__viewProbe?.stop()
    const probe: ViewClickProbe = { before: state(), clicks: [], events: [] }
    const stop = new AbortController()
    const onClick = (event: Event): void => {
      const target = event.target instanceof Element ? event.target.closest('button') : null
      probe.clicks.push(`${target?.textContent?.trim() ?? '(no button)'} ${state()}`)
    }
    const onChange = (event: Event): void => {
      probe.events.push(`${event.type} ${state()}`)
    }
    document.addEventListener('click', onClick, { capture: true, signal: stop.signal })
    document.addEventListener('visibilitychange', onChange, { signal: stop.signal })
    window.addEventListener('blur', onChange, { signal: stop.signal })
    window.addEventListener('focus', onChange, { signal: stop.signal })
    slot.__viewProbe = { probe, stop: () => stop.abort() }
  })
  await root(page).getByRole('button', { name, exact: true }).click()
  try {
    await expect(view(page)).toHaveAttribute('data-view', name.toLowerCase())
  } catch (error) {
    const probe = await page
      .evaluate(
        () => (window as unknown as { __viewProbe?: { probe: ViewClickProbe } }).__viewProbe?.probe
      )
      .catch((probeError: unknown) => `probe unreadable: ${String(probeError)}`)
    console.error(`[calendar switchView ${name}] probe: ${JSON.stringify(probe)}`)
    throw error
  }
}

async function openCreateDrawer(page: Page): Promise<void> {
  await root(page).getByRole('button', { name: 'Create event' }).click()
  await expect(popover(page)).toBeVisible()
}

async function createEvent(
  page: Page,
  opts: { title: string; description?: string; allDay?: boolean }
): Promise<void> {
  await openCreateDrawer(page)
  await titleInput(page).fill(opts.title)
  if (opts.description) {
    await popover(page).getByPlaceholder('Add notes or URL').fill(opts.description)
  }
  if (opts.allDay) await popover(page).getByLabel('All day').check()
  await popover(page).getByTestId('event-edit-save').click()
  await expect(popover(page)).toBeHidden()
}

/** Unchecks one source in the toolbar's filter popover, then closes the popover. */
async function hideSource(page: Page, source: 'memrynote items' | 'Imported calendars') {
  await root(page).getByRole('button', { name: 'Filter calendars' }).click()
  await page.getByText('Sources', { exact: true }).click()
  await page.getByRole('checkbox', { name: source }).uncheck()
  await page.keyboard.press('Escape')
}

/** Settings > Modules > Configure Calendar > Week Starts On, then back to the open Calendar tab. */
async function setWeekStart(page: Page, day: 'Sunday' | 'Monday'): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByTestId('settings-nav')
    .getByRole('button', { name: 'Modules', exact: true })
    .click()
  await page.getByRole('button', { name: 'Configure Calendar', exact: true }).click()
  const option = page.getByRole('radio', { name: day, exact: true })
  await option.click()
  await expect(option).toHaveAttribute('aria-checked', 'true')
  await expect
    .poll(async () => {
      const calendar = await invoke<{ weekStartDay: string }>(page, 'settings_get_group', {
        group: 'calendar'
      })
      return calendar.weekStartDay
    })
    .toBe(day.toLowerCase())
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
}

/** The weekday (0 = Sunday) of the Month grid's first cell, read from its `data-date`. */
const firstMonthWeekday = (page: Page): Promise<number | null> =>
  page.evaluate(() => {
    const date = document
      .querySelector('[data-testid="calendar-view"][data-view="month"] [data-date]')
      ?.getAttribute('data-date')
    if (!date) return null
    const [year, month, day] = date.split('-').map(Number)
    return new Date(year, month - 1, day).getDay()
  })

/**
 * The Week view's first column as "<weekday, 0 = Sunday> <whether its seven days hold today>",
 * read from the column at `data-visible-day-start`.
 */
const firstWeekColumn = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const week = document.querySelector('[data-testid="calendar-view"][data-view="week"]')
    const start = week?.getAttribute('data-visible-day-start')
    const date = week
      ?.querySelector(`[data-testid="calendar-week-scroll"] [data-day-index="${start}"]`)
      ?.getAttribute('data-date')
    if (!date) return null
    const [year, month, day] = date.split('-').map(Number)
    const first = new Date(year, month - 1, day)
    const today = new Date()
    const offset = Math.round(
      (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
        first.getTime()) /
        86_400_000
    )
    return `${first.getDay()} ${offset >= 0 && offset < 7}`
  })

test.describe('Calendar comprehensive e2e', () => {
  test.beforeEach(async function (this: Mocha.Context) {
    await waitForRoomInDay(DAY_ROOM_MS, (ms) => this.timeout(ms))
  })

  test('year view drill-down navigates to month on double-click', async ({ page }) => {
    await openCalendar(page)
    await switchView(page, 'Year')

    await view(page).getByRole('button').first().dblclick()
    await expect(view(page)).toHaveAttribute('data-view', 'month')
  })

  test('the week start set in Settings is the first column of the Month view', async ({ page }) => {
    // The seed connects Google without a default calendar, so Settings > Calendar would open the
    // "Pick your default Google calendar" dialog over the section; that flow is not this case's.
    await invoke(page, 'settings_set_group', {
      group: 'calendar.google',
      patch: { onboardingCompleted: true }
    })
    await openCalendar(page)
    await switchView(page, 'Month')
    await expect.poll(() => firstMonthWeekday(page)).toBe(1)

    await setWeekStart(page, 'Sunday')
    await expect(view(page)).toHaveAttribute('data-view', 'month')
    await expect.poll(() => firstMonthWeekday(page)).toBe(0)

    await setWeekStart(page, 'Monday')
    await expect.poll(() => firstMonthWeekday(page)).toBe(1)
  })

  test('the week start set in Settings is the first column of the Week view', async ({ page }) => {
    await invoke(page, 'settings_set_group', {
      group: 'calendar.google',
      patch: { onboardingCompleted: true }
    })
    await openCalendar(page)
    await switchView(page, 'Week')
    await expect.poll(() => firstWeekColumn(page)).toBe('1 true')

    await setWeekStart(page, 'Sunday')
    await expect(view(page)).toHaveAttribute('data-view', 'week')
    await expect.poll(() => firstWeekColumn(page)).toBe('0 true')

    await setWeekStart(page, 'Monday')
    await expect.poll(() => firstWeekColumn(page)).toBe('1 true')

    await root(page).getByRole('button', { name: 'Next period' }).click()
    await expect.poll(() => firstWeekColumn(page)).toBe('1 false')
    await root(page).getByRole('button', { name: 'Today', exact: true }).click()
    await expect.poll(() => firstWeekColumn(page)).toBe('1 true')
  })

  test('prev/next/today move the anchor and Today returns to current date', async ({ page }) => {
    await openCalendar(page)
    await switchView(page, 'Month')

    const heading = root(page).getByRole('heading').first()
    const initial = (await heading.textContent()) ?? ''

    await root(page).getByRole('button', { name: 'Next period' }).click()
    await expect(heading).not.toHaveText(initial)

    await root(page).getByRole('button', { name: 'Today', exact: true }).click()
    await expect(heading).toHaveText(initial)

    await root(page).getByRole('button', { name: 'Previous period' }).click()
    await expect(heading).not.toHaveText(initial)
  })

  test('toggling memrynote items hides projected items', async ({ page }) => {
    await openCalendar(page)
    await switchView(page, 'Day')
    await expect(chip(page, /Due launch brief/i).first()).toBeVisible()

    await hideSource(page, 'memrynote items')

    await expect(chip(page, /Due launch brief/i)).toHaveCount(0)
  })

  test('toggling Imported calendars hides Google-sourced events', async ({ page }) => {
    await openCalendar(page)
    await switchView(page, 'Day')
    await expect(chip(page, /Imported customer call/i).first()).toBeVisible()

    await hideSource(page, 'Imported calendars')

    await expect(chip(page, /Imported customer call/i)).toHaveCount(0)
  })

  // #3546: a task write reaches the open view through `useCalendarChangeEvents` (task events and
  // `calendar:changed`), with no reload and no view switch.
  test('a task given a due date shows in the open Day view without a refresh', async ({ page }) => {
    const title = `Dated ${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')
    await expect(chip(page, /Due launch brief/i).first()).toBeVisible()
    const id = await createTaskInDb(page, title)
    await expect(chip(page, title)).toHaveCount(0)

    const updated = await invoke<{ success: boolean; error?: string | null }>(
      page,
      'tasks_update',
      { input: { id, dueDate: toIsoDay(new Date()) } }
    )
    if (!updated.success) throw new Error(`tasks_update failed: ${JSON.stringify(updated)}`)

    await expect(chip(page, title).first()).toBeVisible()
    await expect(view(page)).toHaveAttribute('data-view', 'day')
  })

  test('creates a timed event from the toolbar plus button', async ({ page }) => {
    const title = `Timed ${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')

    await createEvent(page, { title, description: 'Discuss roadmap' })

    await expect(chip(page, title).first()).toBeVisible()
  })

  test('creates an all-day event', async ({ page }) => {
    const title = `AllDay ${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')

    await createEvent(page, { title, allDay: true })

    await expect(chip(page, title).first()).toBeVisible()
  })

  test('discards a new event only after confirmation', async ({ page }) => {
    const title = `Discarded ${Date.now()}`
    await openCalendar(page)
    await openCreateDrawer(page)

    await titleInput(page).fill(title)
    await page.keyboard.press('Escape')
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()

    await expect(popover(page)).toHaveCount(0)
    await expect(chip(page, title)).toHaveCount(0)
  })

  test('saves a reminder from the close prompt and shows it when reopened', async ({ page }) => {
    const title = `Reminder ${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')
    await createEvent(page, { title })
    await chip(page, title).first().click()
    await popover(page).getByTestId('event-reminder-select-0').click()
    await page.getByRole('option', { name: '15 minutes before', exact: true }).click()
    const create = await root(page).getByRole('button', { name: 'Create event' }).boundingBox()
    if (!create) throw new Error('Create event button is not visible')
    await page.mouse.click(create.x + create.width / 2, create.y + create.height / 2)
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).click()
    await expect(titleInput(page)).toHaveValue(title)
    await popover(page).getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Save', exact: true }).click()

    await expect(popover(page)).toHaveCount(0)
    await chip(page, title).first().click()
    await expect(popover(page).getByTestId('event-reminder-select-0')).toHaveText(
      '15 minutes before'
    )
  })

  test('Create is disabled while the title is empty', async ({ page }) => {
    await openCalendar(page)
    await openCreateDrawer(page)

    await expect(popover(page).getByTestId('event-edit-save')).toBeDisabled()

    await titleInput(page).fill('Now valid')
    await expect(popover(page).getByTestId('event-edit-save')).toBeEnabled()
  })

  test('opens an existing Memry event in edit mode and renames it', async ({ page }) => {
    const stamp = Date.now()
    const original = `OriginalE2E-${stamp}`
    const renamed = `RenamedE2E-${stamp}`
    await openCalendar(page)
    await switchView(page, 'Day')
    await createEvent(page, { title: original })

    await chip(page, original).first().click()
    await expect(popover(page)).toHaveAttribute('aria-label', 'Edit calendar event')

    await titleInput(page).fill(renamed)
    await popover(page).getByTestId('event-edit-save').click()

    await expect(chip(page, renamed).first()).toBeVisible()
    await expect(chip(page, original)).toHaveCount(0)
  })
})

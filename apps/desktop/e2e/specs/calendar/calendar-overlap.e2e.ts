// Overlapping timed events, ported from Electron's `tests/e2e/calendar-overlap.e2e.ts`.
// `e2e_seed_calendar_projection` with `overlapMemryTitle` seeds a Memry event 9:00 to 10:00 next
// to the imported Google event 9:30 to 10:30. Day and week view lay the two out in separate lanes:
// their boxes are horizontally disjoint, and the point a user clicks in each chip hits that chip.
// Chips that cover each other would send every click to whichever one paints on top.
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { waitForAppReady } from '../../harness/app-helpers'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { invokeTest } from '../../harness/invoke-test'
import { vaultOpen } from '../../harness/notes'
import { expect, test as base } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

const SEED = {
  day: toIsoDay(new Date()),
  importedTitle: 'Imported customer call',
  taskTitle: 'Due launch brief',
  reminderTitle: 'Medication reminder',
  snoozeTitle: 'Review investor email',
  overlapMemryTitle: 'Prep for customer call'
}

/** The seed also lands a reminder and a snooze on the day; see `calendar.e2e.ts`. */
const DAY_ROOM_MS = TEST_TIMEOUT_MS + 2 * 60_000
const SETTLE_FRAMES = 30
const SETTLE_TIMEOUT_MS = 15_000

function toIsoDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const test = base.extend<{ page: Page }>({
  page: async ({ app, page }, use) => {
    await vaultOpen(page)
    await waitForAppReady(page)
    await invokeTest(app, 'e2e_seed_calendar_projection', { input: SEED })
    await use(page)
  }
})

/**
 * The Google refresh control renders once the calendar sources query returns, and its width moves
 * the view switcher: a click aimed at a view before that can land on its neighbour (run
 * 47537630564 stayed on week), so the click repeats until the view holds.
 */
async function openCalendarView(page: Page, name: 'Day' | 'Week' | 'Timeline'): Promise<void> {
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  await expect(page.getByTestId('calendar-page')).toBeVisible()
  const view = page.getByTestId('calendar-view')
  const want = name.toLowerCase()
  await expect
    .poll(
      async () => {
        if ((await view.getAttribute('data-view')) !== want) {
          await page.getByTestId('calendar-page').getByRole('button', { name, exact: true }).click()
        }
        return view.getAttribute('data-view')
      },
      { timeout: 60_000, intervals: [500, 1_000] }
    )
    .toBe(want)
}

/**
 * The week grid is a horizontal virtualizer that re-centers on today and recycles day columns, so
 * a chip found mid-scroll can detach before it is measured. Wait until its scroll position holds
 * for SETTLE_FRAMES rendered frames (`calendar-week-scroll.e2e.ts` settles the same way).
 */
async function settleWeekScroll(page: Page): Promise<void> {
  const held = await pollUntil(
    () =>
      page.evaluate(async (frames: number) => {
        const scroller = document.querySelector('[data-testid="calendar-week-scroll"]')
        if (!scroller) return false
        const first = scroller.scrollLeft
        for (let frame = 0; frame < frames; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
          if (scroller.scrollLeft !== first) return false
        }
        return true
      }, SETTLE_FRAMES),
    { timeoutMs: SETTLE_TIMEOUT_MS }
  )
  if (!held) throw new Error(`week scroll did not hold for ${SETTLE_FRAMES} frames`)
}

/** Whether the element at the chip's center, where a click lands, is the chip or inside it. */
const hitsItself = (chip: Locator): Promise<boolean> =>
  chip.evaluate((el: HTMLElement) => {
    const box = el.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return hit !== null && el.contains(hit)
  })

/** Both chips are visible, sit in disjoint horizontal lanes, and each takes its own clicks. */
async function expectOwnLanes(memryChip: Locator, externalChip: Locator): Promise<void> {
  await expect(memryChip).toBeVisible()
  await expect(externalChip).toBeVisible()
  await memryChip.scrollIntoViewIfNeeded()

  const memryBox = await memryChip.boundingBox()
  const externalBox = await externalChip.boundingBox()
  if (!memryBox || !externalBox) throw new Error('expected both chips to have bounding boxes')
  const disjoint =
    memryBox.x + memryBox.width <= externalBox.x || externalBox.x + externalBox.width <= memryBox.x
  if (!disjoint) {
    throw new Error(
      `expected disjoint horizontal regions, got Memry ${JSON.stringify(memryBox)} vs external ${JSON.stringify(externalBox)}`
    )
  }
  expect(await hitsItself(memryChip)).toBe(true)
  expect(await hitsItself(externalChip)).toBe(true)
}

async function createAllDayEvent(page: Page): Promise<string> {
  const title = 'All-day planning'
  const start = new Date(SEED.day + 'T00:00:00Z')
  await invoke(page, 'calendar_create_event', {
    input: {
      title,
      isAllDay: true,
      startAt: start.toISOString(),
      endAt: new Date(start.getTime() + 86_400_000).toISOString()
    }
  })
  return title
}

test.describe('Calendar overlapping events layout', () => {
  test.beforeEach(async function (this: Mocha.Context) {
    await waitForRoomInDay(DAY_ROOM_MS, (ms) => this.timeout(ms))
  })

  test('overlapping chips render side by side in day view with distinct hit regions', async ({
    page
  }) => {
    await openCalendarView(page, 'Day')
    const grid = page.getByTestId('day-time-grid')
    const externalChip = grid.getByRole('button', { name: new RegExp(SEED.importedTitle) })

    await expectOwnLanes(
      grid.getByRole('button', { name: new RegExp(SEED.overlapMemryTitle) }),
      externalChip
    )

    // A real click on the external chip opens its own promote dialog, not the Memry event.
    await externalChip.click()
    await expect(page.getByTestId('promote-external-dialog')).toBeVisible()
  })

  test('hides an all-day editor when its chip scrolls behind the week gutter', async ({ page }) => {
    const title = await createAllDayEvent(page)
    await openCalendarView(page, 'Week')
    await settleWeekScroll(page)
    const chip = page
      .getByTestId('week-all-day-strip')
      .getByRole('button', { name: new RegExp(title) })
      .first()
    await chip.click()
    const editor = page.getByTestId('event-edit-popover')
    await expect(editor).toBeVisible()
    const bounds = await chip.boundingBox()
    if (!bounds) throw new Error('missing all-day chip')
    await page.getByTestId('calendar-week-scroll').evaluate((grid: HTMLElement, right: number) => {
      grid.scrollBy(right - grid.getBoundingClientRect().left + 10, 0)
    }, bounds.x + bounds.width)
    await expect(editor).toBeHidden()
  })

  test('hides a covered timeline bar editor but still opens the sticky label', async ({ page }) => {
    const title = await createAllDayEvent(page)
    await openCalendarView(page, 'Timeline')
    const row = page.getByRole('row', { name: new RegExp(title) }).first()
    const bar = row.getByTestId('timeline-event-bar')
    await expect(bar).toBeVisible()
    const label = row.getByRole('gridcell').first()
    const labelBox = await label.boundingBox()
    if (!labelBox) throw new Error('missing sticky label')
    const moveBar = (left: number) =>
      bar.evaluate((el: HTMLElement, x: number) => {
        const scroller = el.closest('[data-calendar-scroll]')
        if (!scroller) throw new Error('missing timeline scroller')
        scroller.scrollBy(el.getBoundingClientRect().left - x, 0)
      }, left)
    await moveBar(labelBox.x + labelBox.width + 160)
    await bar.dblclick()
    const editor = page.getByTestId('event-edit-popover')
    await expect(editor).toBeVisible()
    await moveBar(labelBox.x + labelBox.width / 2)
    await expect(editor).toBeHidden()
    await page.keyboard.press('Escape')
    await label.dblclick()
    await expect(page.getByTestId('event-edit-popover')).toBeVisible()
  })

  test('week editor follows its chip and returns with it after scrolling away', async ({
    page
  }) => {
    await openCalendarView(page, 'Week')
    await settleWeekScroll(page)
    const grid = page.getByTestId('calendar-week-scroll')
    const chip = grid.getByRole('button', { name: new RegExp(SEED.overlapMemryTitle) }).first()
    await chip.evaluate((el: HTMLElement) =>
      el.scrollIntoView({ block: 'center', inline: 'nearest' })
    )
    await chip.click()
    const editor = page.getByTestId('event-edit-popover')
    await expect(editor).toBeVisible()
    const before = await editor.boundingBox()
    if (!before) throw new Error('missing editor bounds')
    const start = await grid.evaluate((el: HTMLElement) => {
      const top = el.scrollTop
      el.scrollBy(0, 80)
      return top
    })
    await expect
      .poll(async () => (await editor.boundingBox())?.y)
      .toBeLessThanOrEqual(before.y - 60)
    const left = await grid.evaluate((el: HTMLElement) => {
      const initial = el.scrollLeft
      el.scrollBy(el.clientWidth * 2, 0)
      return initial
    })
    await expect(editor).toBeHidden()
    await grid.evaluate(
      (el: HTMLElement, point: { left: number; top: number }) => el.scrollTo(point),
      { left, top: start }
    )
    await expect(editor).toBeVisible()
  })

  test('overlapping chips render side by side in week view with distinct hit regions', async ({
    page
  }) => {
    await openCalendarView(page, 'Week')
    await settleWeekScroll(page)
    const weekGrid = page.getByTestId('calendar-week-scroll')

    await expectOwnLanes(
      weekGrid.getByRole('button', { name: new RegExp(SEED.overlapMemryTitle) }).first(),
      weekGrid.getByRole('button', { name: new RegExp(SEED.importedTitle) }).first()
    )
  })
})

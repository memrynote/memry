// Infinite horizontal scroll of the calendar's week view, ported from Electron's
// `calendar-week-scroll.e2e.ts` (#3546): scrolling moves the visible week without snapping back,
// and Today, Next and Previous land on the expected day.
//
// Electron settled on a value that held for 500 ms of wall clock. Here a value is settled once the
// scroll position and `data-visible-day-start` hold for SETTLE_FRAMES rendered frames: a loaded
// runner renders fewer frames per second, so the window stretches with it instead of expiring
// while a smooth scroll is still running.
import { dismissFirstRunOnboarding } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'
import { pollUntil } from '../../harness/wait'

const SETTLE_FRAMES = 30
const STABLE_TIMEOUT_MS = 15_000

/** Each case starts on an open vault with the tour dismissed, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await appReady(page)
    await dismissFirstRunOnboarding(page)
    await use(page)
  }
})

async function getVisibleDayStart(page: Page): Promise<number> {
  const value = await page.getByTestId('calendar-view').getAttribute('data-visible-day-start')
  if (value == null) {
    throw new Error('calendar-view is missing data-visible-day-start attribute')
  }
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed)) {
    throw new Error(`data-visible-day-start is not numeric: ${value}`)
  }
  return parsed
}

/** The visible day start once it and the scroll position held for `frames` frames, else null. */
const heldVisibleDayStart = (page: Page): Promise<number | null> =>
  page.evaluate(async (frames: number) => {
    const view = document.querySelector('[data-testid="calendar-view"]')
    const scroller = document.querySelector('[data-testid="calendar-week-scroll"]')
    if (!view || !scroller) return null
    const read = (): string =>
      `${scroller.scrollLeft}|${view.getAttribute('data-visible-day-start') ?? ''}`
    const first = read()
    for (let frame = 0; frame < frames; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      if (read() !== first) return null
    }
    const day = Number.parseInt(view.getAttribute('data-visible-day-start') ?? '', 10)
    return Number.isFinite(day) ? day : null
  }, SETTLE_FRAMES)

async function settledVisibleDayStart(page: Page): Promise<number> {
  const day = await pollUntil(async () => (await heldVisibleDayStart(page)) ?? undefined, {
    timeoutMs: STABLE_TIMEOUT_MS
  })
  if (day === undefined) {
    throw new Error(
      `visible day start did not hold for ${SETTLE_FRAMES} frames within ${STABLE_TIMEOUT_MS}ms`
    )
  }
  return day
}

/**
 * Opens the calendar week view and dismisses the unlinked-vault connection invitation overlay
 * (`calendar-invitation.tsx`) once it renders.
 */
async function openCalendarWeekView(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Calendar', exact: true }).click()
  const calendarPage = page.getByTestId('calendar-page')
  await expect(calendarPage).toBeVisible()
  const invitation = calendarPage.getByTestId('calendar-invitation')
  await expect(invitation).toBeVisible()
  await invitation.getByRole('button', { name: 'Not now', exact: true }).click()
  await expect(invitation).toBeHidden()
  await calendarPage.getByRole('button', { name: 'Week', exact: true }).click()
  await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'week')
  await expect(page.getByTestId('calendar-week-scroll')).toBeVisible()
  // Let the virtualizer's initial scroll and scroll listener settle, so visibleDayStart reflects
  // the landed scrollLeft, not the pre-scroll state.
  await settledVisibleDayStart(page)
}

async function scrollBy(page: Page, deltaX: number): Promise<void> {
  await page.evaluate((dx: number) => {
    const el = document.querySelector<HTMLElement>('[data-testid="calendar-week-scroll"]')
    if (!el) throw new Error('calendar-week-scroll is missing')
    el.scrollBy({ left: dx, behavior: 'auto' })
  }, deltaX)
}

test.describe('Calendar week view infinite horizontal scroll', () => {
  test('scrolling right advances the visible week and does not snap back', async ({ page }) => {
    await openCalendarWeekView(page)
    const initial = await getVisibleDayStart(page)

    await scrollBy(page, 400)
    const afterScroll = await settledVisibleDayStart(page)
    expect(afterScroll).toBeGreaterThan(initial)

    // No snap-back: after a second settle window, the value has not regressed below where it was.
    const stillAfter = await settledVisibleDayStart(page)
    expect(stillAfter).toBeGreaterThanOrEqual(afterScroll)
  })

  test('scrolling left brings the visible week back toward the origin', async ({ page }) => {
    await openCalendarWeekView(page)
    const initial = await getVisibleDayStart(page)

    await scrollBy(page, 800)
    const afterForward = await settledVisibleDayStart(page)
    expect(afterForward).toBeGreaterThan(initial)

    await scrollBy(page, -500)
    const afterLeft = await settledVisibleDayStart(page)
    expect(afterLeft).toBeLessThan(afterForward)
  })

  test('Today button returns the visible week to the starting position', async ({ page }) => {
    await openCalendarWeekView(page)
    const initial = await getVisibleDayStart(page)

    await scrollBy(page, 1200)
    const scrolledAway = await settledVisibleDayStart(page)
    expect(scrolledAway).toBeGreaterThan(initial)

    await page
      .getByTestId('calendar-page')
      .getByRole('button', { name: 'Today', exact: true })
      .click()

    const afterToday = await settledVisibleDayStart(page)
    // Scroll-to-anchor feedback can leave one day of rounding slack; anything tighter is
    // product-internal and not user-observable.
    expect(Math.abs(afterToday - initial)).toBeLessThanOrEqual(1)
  })

  test('Next button moves the visible week forward and Previous rewinds it', async ({ page }) => {
    await openCalendarWeekView(page)
    const initial = await getVisibleDayStart(page)

    await page.getByTestId('calendar-page').getByRole('button', { name: 'Next period' }).click()
    const afterNext = await settledVisibleDayStart(page)
    const nextDelta = afterNext - initial
    expect(nextDelta).toBeGreaterThanOrEqual(1)
    expect(nextDelta).toBeLessThanOrEqual(14)

    await page.getByTestId('calendar-page').getByRole('button', { name: 'Previous period' }).click()
    // Previous is a smooth scroll: poll until it lands near the start before settling.
    await expect
      .poll(async () => Math.abs((await getVisibleDayStart(page)) - initial), {
        timeout: STABLE_TIMEOUT_MS
      })
      .toBeLessThanOrEqual(1)
    const afterPrev = await settledVisibleDayStart(page)
    expect(afterPrev).toBeLessThan(afterNext)
    expect(Math.abs(afterPrev - initial)).toBeLessThanOrEqual(1)
  })
})

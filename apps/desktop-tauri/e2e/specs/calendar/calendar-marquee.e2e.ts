// Marquee quick-create on the calendar's time grid, ported from Electron's
// `calendar-marquee.e2e.ts` (#3546): a drag over the day or week grid opens the quick-create
// popover, Enter or Save creates an event whose chip spans the dragged hours, and Cancel creates
// nothing. The grid listens for mouse events, which the WebDriver pointer actions deliver.
import { glide } from '../../harness/editor'
import { dismissFirstRunOnboarding } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'
import { HOUR_HEIGHT } from '../../../src/renderer/src/components/calendar/time-grid-constants'

/** Each case starts on an open vault with the tour dismissed, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await appReady(page)
    await dismissFirstRunOnboarding(page)
    await use(page)
  }
})

async function scrollCalendarToTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const dayView = document.querySelector('[data-testid="calendar-view"]')
    let parent: HTMLElement | null = dayView?.parentElement ?? null
    while (parent) {
      const overflow = getComputedStyle(parent).overflowY
      if (overflow === 'auto' || overflow === 'scroll') {
        parent.scrollTop = 0
        break
      }
      parent = parent.parentElement
    }
  })
}

async function openCalendar(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Calendar' }).click()
  await expect(page.getByTestId('calendar-page')).toBeVisible()
}

async function switchView(page: Page, name: 'Day' | 'Week'): Promise<void> {
  await page.getByTestId('calendar-page').getByRole('button', { name, exact: true }).click()
  await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', name.toLowerCase())
}

async function dragSelection(page: Page, columnXOffset: number, durationHours = 1): Promise<void> {
  const dayView = page.getByTestId('calendar-view')
  await expect(dayView).toBeVisible()
  await scrollCalendarToTop(page)

  const box = await dayView.boundingBox()
  if (!box) throw new Error('calendar view has no bounding box')

  // Drag relative to the grid's own row height so a "1 hour" drag really is one hour.
  const x = box.x + columnXOffset
  const yStart = box.y + HOUR_HEIGHT
  const yEnd = box.y + HOUR_HEIGHT + HOUR_HEIGHT * durationHours

  await page.mouse.move(x, yStart)
  await page.mouse.down()
  await glide(page, { x, y: yEnd }, 8)
  await page.mouse.up()
}

const chipNamed = (page: Page, title: string | RegExp) =>
  page
    .getByTestId('calendar-page')
    .getByRole('button', { name: typeof title === 'string' ? new RegExp(title) : title })

test.describe('Calendar — marquee quick-create', () => {
  test('drag + Enter creates event (day view)', async ({ page }) => {
    const title = `MarqueeEnter-${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')

    await dragSelection(page, 140)

    const dialog = page.getByTestId('quick-create-popover')
    await expect(dialog).toBeVisible()

    const titleInput = dialog.getByPlaceholder('New Event')
    await titleInput.fill(title)
    await titleInput.press('Enter')

    await expect(dialog).toBeHidden()
    await expect(chipNamed(page, title).first()).toBeVisible()
  })

  test('drag + Save-button click creates event (day view) — regression', async ({ page }) => {
    const title = `MarqueeSaveClick-${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')

    await dragSelection(page, 140)

    const dialog = page.getByTestId('quick-create-popover')
    await expect(dialog).toBeVisible()

    await dialog.getByPlaceholder('New Event').fill(title)
    await dialog.getByTestId('quick-create-save').click()

    await expect(dialog).toBeHidden()
    await expect(chipNamed(page, title).first()).toBeVisible()
  })

  test('drag + Save-button click creates event (week view) — regression', async ({ page }) => {
    const title = `MarqueeWeekSave-${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Week')

    // The week grid lays out 7 columns; a column other than the first catches column-index
    // regressions.
    await dragSelection(page, 280)

    const dialog = page.getByTestId('quick-create-popover')
    await expect(dialog).toBeVisible()

    await dialog.getByPlaceholder('New Event').fill(title)
    await dialog.getByTestId('quick-create-save').click()

    await expect(dialog).toBeHidden()
    await expect(chipNamed(page, title).first()).toBeVisible()
  })

  test('created event renders with height matching dragged duration — regression', async ({
    page
  }) => {
    const title = `MarqueeDuration-${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Day')

    await dragSelection(page, 140, 2)

    const dialog = page.getByTestId('quick-create-popover')
    await expect(dialog).toBeVisible()

    await dialog.getByPlaceholder('New Event').fill(title)
    await dialog.getByTestId('quick-create-save').click()

    await expect(dialog).toBeHidden()
    const chip = chipNamed(page, title).first()
    await expect(chip).toBeVisible()

    // The chip wrapper is positioned at durationMinutes × (HOUR_HEIGHT / 60), so 2 hours is
    // 2 × HOUR_HEIGHT, with tolerance for rounding. The bug rendered the 24 px minimum of a
    // < 15-min event regardless of duration.
    const chipBox = await chip.boundingBox()
    if (!chipBox) throw new Error('chip has no bounding box')
    expect(chipBox.height).toBeGreaterThanOrEqual(2 * HOUR_HEIGHT - 16)
    expect(chipBox.height).toBeLessThanOrEqual(2 * HOUR_HEIGHT + 16)
  })

  test('created event renders with correct duration in week view — regression', async ({
    page
  }) => {
    const title = `MarqueeWeekDuration-${Date.now()}`
    await openCalendar(page)
    await switchView(page, 'Week')

    await dragSelection(page, 280, 2)

    const dialog = page.getByTestId('quick-create-popover')
    await expect(dialog).toBeVisible()

    await dialog.getByPlaceholder('New Event').fill(title)
    await dialog.getByTestId('quick-create-save').click()

    await expect(dialog).toBeHidden()
    const chip = chipNamed(page, title).first()
    await expect(chip).toBeVisible()

    // The chip itself, not only its positioned wrapper, fills the slot: the bug left a ~24 px
    // chip inside a full-duration wrapper, which looked like a 15-min block.
    const chipBox = await chip.boundingBox()
    if (!chipBox) throw new Error('chip has no bounding box')
    expect(chipBox.height).toBeGreaterThanOrEqual(2 * HOUR_HEIGHT - 16)
    expect(chipBox.height).toBeLessThanOrEqual(2 * HOUR_HEIGHT + 16)
  })

  test('Cancel button dismisses without creating', async ({ page }) => {
    await openCalendar(page)
    await switchView(page, 'Day')
    await dragSelection(page, 140)

    const dialog = page.getByTestId('quick-create-popover')
    await expect(dialog).toBeVisible()
    await dialog.getByPlaceholder('New Event').fill('Discarded')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await expect(dialog).toBeHidden()
    await expect(chipNamed(page, /Discarded/)).toHaveCount(0)
  })
})

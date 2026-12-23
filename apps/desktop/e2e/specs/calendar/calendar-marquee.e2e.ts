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

/**
 * Electron's walk up from the view, plus the view's own `[data-calendar-scroll]`: the day and week
 * grids scroll inside the view, so the walk alone left them at the current hour. A drag that starts
 * by the top edge of a scrolled grid auto-scrolls it up once a frame, and the selection shrinks by
 * however many frames the drag took (a 2 h week drag came out 60-72 px on macOS at 03:27 UTC).
 */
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
    const grid = dayView?.querySelector<HTMLElement>('[data-calendar-scroll]')
    if (grid) grid.scrollTop = 0
  })
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector('[data-testid="calendar-view"] [data-calendar-scroll]')?.scrollTop
      )
    )
    .toBe(0)
}

/**
 * Opens the calendar and waits for its toolbar to take its final width. The "Connect Google" pill
 * (`google-calendar-connect-prompt.tsx`) renders once the Google status read returns, and its
 * width pushes the view switcher left: a click aimed at "Day" before that landed on "Year" on
 * Windows. No Google account is linked here, so the pill always shows.
 */
async function openCalendar(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Calendar' }).click()
  await expect(page.getByTestId('calendar-page')).toBeVisible()
  await expect(
    page.getByTestId('calendar-page').getByRole('button', { name: 'Connect Google', exact: true })
  ).toBeVisible()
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

/**
 * Clicks Save as a real mouse does. Save submits on `pointerdown` and cancels it, and a cancelled
 * `pointerdown` suppresses the press's `mousedown` and `mouseup`. The driver's click sends its
 * `mousedown` anyway, which the time grid behind the portal takes as a new marquee: the popover
 * closes and the release lands on whatever is under the point once it is gone: on the 686 px tall
 * macOS window a date button `26`, and the day view's new event never showed (run 46792822113).
 * The press and the release run in separate scripts, so React renders between them as it does
 * between real events.
 */
async function pressSave(page: Page): Promise<void> {
  const save = page.getByTestId('quick-create-popover').getByTestId('quick-create-save')
  await expect(save).toBeEnabled()
  const box = await save.boundingBox()
  if (!box) throw new Error('Save has no bounding box')
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const cancelled = await page.evaluate(({ x, y }: { x: number; y: number }) => {
    const el = document.elementFromPoint(x, y) ?? document.body
    const mouse = {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      clientX: x,
      clientY: y
    }
    const pointer = { ...mouse, pointerId: 1, pointerType: 'mouse', isPrimary: true }
    const go = el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
    if (go) el.dispatchEvent(new MouseEvent('mousedown', { ...mouse, buttons: 1, detail: 1 }))
    ;(window as unknown as { __pressed: Element }).__pressed = el
    return !go
  }, at)
  await page.evaluate(
    ({ x, y, suppressed }: { x: number; y: number; suppressed: boolean }) => {
      const pressed = (window as unknown as { __pressed: Element }).__pressed
      const el = document.elementFromPoint(x, y) ?? document.body
      const mouse = {
        bubbles: true,
        cancelable: true,
        composed: true,
        button: 0,
        clientX: x,
        clientY: y
      }
      const pointer = { ...mouse, pointerId: 1, pointerType: 'mouse', isPrimary: true }
      el.dispatchEvent(new PointerEvent('pointerup', pointer))
      if (!suppressed) el.dispatchEvent(new MouseEvent('mouseup', { ...mouse, detail: 1 }))
      // A click goes to the element pressed and released on; a disabled button gets none.
      const button = el.closest('button')
      if (
        pressed.isConnected &&
        (pressed.contains(el) || el.contains(pressed)) &&
        !button?.disabled
      ) {
        el.dispatchEvent(new MouseEvent('click', { ...mouse, detail: 1 }))
      }
    },
    { ...at, suppressed: cancelled }
  )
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
    await pressSave(page)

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
    await pressSave(page)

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
    await pressSave(page)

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
    await pressSave(page)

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

// The Home calendar widget picks up new events (#1911), ported from Electron's
// `tests/e2e/home-calendar-widget-refresh.e2e.ts`. A tab group mounts only its active tab, so an
// event created while the board sits in a background tab reaches it only through the app-level
// `useCalendarChangeEvents` listener (App.tsx). Each case asserts the widget catches up with no
// reload and no relaunch: a reload would refetch everything and prove nothing.
//
// The widget (`calendar-widget.tsx`) lists the local day, `[local midnight, next local midnight)`,
// as `<li data-testid="calendar-event">` rows, so events are created at a local hour today.
import { navigateTo, setOpenPagesInNewTab } from '../../harness/app-helpers'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { HOME_SEL, expect, homeReady, test } from '../../harness/home-widgets'
import { invokeTest } from '../../harness/invoke-test'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'

const calendarWidget = '[data-testid="widget"][data-widget-type="calendar"]'

/** Adds the calendar widget through the gallery dropdown and waits for its body. */
async function addCalendarWidget(page: Page): Promise<void> {
  const trigger = page.locator(HOME_SEL.addWidgetTrigger)
  await expect(trigger).toBeVisible({ timeout: 20_000 })
  await trigger.click()
  await expect(page.locator(HOME_SEL.gallery)).toBeVisible({ timeout: 20_000 })
  await page.locator(`${HOME_SEL.galleryItem}[data-widget-type="calendar"]`).click()
  await expect(page.locator(HOME_SEL.gallery)).toBeHidden({ timeout: 20_000 })
  await expect(page.locator(calendarWidget)).toBeVisible({ timeout: 20_000 })
}

/** The widget's rows holding `title`. */
const rowsWith = (page: Page, title: string): Locator =>
  page.locator(calendarWidget).locator('[data-testid="calendar-event"]').filter({ hasText: title })

/** An ISO instant at a local wall-clock hour today, inside the widget's local-day range (#1920). */
function todayLocalAt(hour: number): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0).toISOString()
}

/** Creates a Memry event through the command the calendar UI calls (`calendar-service.ts`). */
async function createEvent(page: Page, title: string, hour: number): Promise<void> {
  const result = await invoke<{ success: boolean }>(page, 'calendar_create_event', {
    input: {
      title,
      startAt: todayLocalAt(hour),
      endAt: todayLocalAt(hour + 1),
      timezone: 'UTC',
      isAllDay: false
    }
  })
  expect(result.success).toBe(true)
}

test.describe('Home calendar widget picks up new events (#1911)', () => {
  test('an event created while the board is the active tab appears without a refresh', async ({
    page
  }) => {
    await homeReady(page)
    await addCalendarWidget(page)

    const title = `Widget refresh event ${Date.now()}`
    await expect(rowsWith(page, title)).toHaveCount(0)

    await createEvent(page, title, 12)

    // No reload: the broadcast alone has to bring the row in.
    await expect(rowsWith(page, title)).toHaveCount(1, { timeout: 15_000 })
  })

  test('an event created on the Calendar tab appears when the board comes back', async ({
    page
  }) => {
    await homeReady(page)
    await addCalendarWidget(page)

    // Keep the Home tab in the strip so switching away only unmounts it.
    await setOpenPagesInNewTab(page, true)

    const title = `Background board event ${Date.now()}`
    await expect(rowsWith(page, title)).toHaveCount(0)

    await navigateTo(page, 'calendar')
    await expect(page.locator('[data-testid="calendar-page"]')).toBeVisible({ timeout: 20_000 })
    // The board is a background tab now, so its widgets are unmounted.
    await expect(page.locator(calendarWidget)).toHaveCount(0)

    await createEvent(page, title, 13)

    await page.locator(HOME_SEL.tab).filter({ hasText: 'Home' }).first().click()
    await expect(page.locator(HOME_SEL.homePage)).toBeVisible({ timeout: 20_000 })

    // Still no reload: only the app-level listener marks the board's range invalid while it is
    // inside its staleTime.
    await expect(rowsWith(page, title)).toHaveCount(1, { timeout: 15_000 })
  })

  test.describe('from a calendar provider', () => {
    // The seed lands its reminder and snooze later today, so a case that crosses midnight would
    // move the widget's day off the seeded one (`calendar.e2e.ts`).
    test.beforeEach(async function (this: Mocha.Context) {
      await waitForRoomInDay(TEST_TIMEOUT_MS + 2 * 60_000, (ms) => this.timeout(ms))
    })

    test('an event that arrives from a calendar provider while the board is open appears', async ({
      app,
      page
    }) => {
      await homeReady(page)
      await addCalendarWidget(page)

      const importedTitle = 'Imported customer call'
      const now = new Date()
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
        now.getDate()
      ).padStart(2, '0')}`

      await expect(rowsWith(page, importedTitle)).toHaveCount(0)

      // The hook imports the event through the Google pull and announces it the way the Google
      // runner announces a pass (`src-tauri/src/e2e/calendar.rs`), so no event is sent by hand.
      await invokeTest(app, 'e2e_seed_calendar_projection', {
        input: {
          day,
          importedTitle,
          taskTitle: 'Due launch brief',
          reminderTitle: 'Medication reminder',
          snoozeTitle: 'Review investor email'
        }
      })

      // No reload: only the provider's broadcast can bring the row in.
      await expect(rowsWith(page, importedTitle)).toHaveCount(1, { timeout: 15_000 })
    })
  })
})

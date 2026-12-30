// Deleting a Memry calendar event. The chip's context menu offers "Delete event"
// (`components/calendar/calendar-item-chip.tsx`), the page asks for confirmation
// (`delete-calendar-event-dialog.tsx`) and deletes through `useDeleteCalendarEvent`
// (`hooks/use-calendar-mutations.ts`, `calendar_delete_event`), as Electron's
// `apps/desktop/src/renderer/src/hooks/use-calendar-mutations.ts:9` does. Electron has no spec for
// it. Both events are local and created through the week grid's marquee, so no seed or Google
// account is involved. The context menu is native, which WebDriver cannot click: the case queues
// its answer with `e2e_set_next_context_menu_selection`.
import { dismissFirstRunOnboarding } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { glide } from '../../harness/editor'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { expect, test as base } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { HOUR_HEIGHT } from '../../../src/renderer/src/components/calendar/time-grid-constants'

interface StoredEvent {
  id: string
  title: string
  startAt: string
  endAt: string | null
  isAllDay: boolean
}

const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await appReady(page)
    await dismissFirstRunOnboarding(page)
    await use(page)
  }
})

/** The events are created on today's column: the case ends before midnight moves the views. */
const DAY_ROOM_MS = TEST_TIMEOUT_MS + 2 * 60_000

function toIsoDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** The rail button: after a reload the restored Calendar tab is a second "Calendar" button. */
async function openCalendar(page: Page): Promise<void> {
  await page.getByTestId('rail-calendar').click()
  await expect(page.getByTestId('calendar-page')).toBeVisible()
}

async function switchView(page: Page, name: 'Day' | 'Week'): Promise<void> {
  await page.getByTestId('calendar-page').getByRole('button', { name, exact: true }).click()
  await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', name.toLowerCase())
}

async function scrollGridToTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>(
      '[data-testid="calendar-view"] [data-calendar-scroll]'
    )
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

/** Drags today's week column from `startHour` for one hour and saves the quick-create as `title`. */
async function createInWeek(page: Page, title: string, startHour: number): Promise<void> {
  await scrollGridToTop(page)
  const column = page.locator(
    `[data-testid="calendar-week-scroll"] [data-date="${toIsoDay(new Date())}"]`
  )
  const box = await column.boundingBox()
  if (!box) throw new Error("today's week column has no bounding box")
  const x = box.x + box.width / 2
  await page.mouse.move(x, box.y + HOUR_HEIGHT * startHour + 2)
  await page.mouse.down()
  await glide(page, { x, y: box.y + HOUR_HEIGHT * (startHour + 1) + 2 }, 8)
  await page.mouse.up()

  const dialog = page.getByTestId('quick-create-popover')
  await expect(dialog).toBeVisible()
  const titleInput = dialog.getByPlaceholder('New Event')
  await titleInput.fill(title)
  await titleInput.press('Enter')
  await expect(dialog).toBeHidden()
}

const chipIn = (page: Page, grid: 'calendar-week-scroll' | 'day-time-grid', title: string) =>
  page.getByTestId(grid).getByRole('button', { name: new RegExp(title) })

async function storedEvents(page: Page): Promise<StoredEvent[]> {
  const listed = await invoke<{ events: StoredEvent[] }>(page, 'calendar_list_events', {
    input: {}
  })
  return listed.events.map(({ id, title, startAt, endAt, isAllDay }) => ({
    id,
    title,
    startAt,
    endAt,
    isAllDay
  }))
}

test.describe('Calendar — delete a Memry event', () => {
  test.beforeEach(async function (this: Mocha.Context) {
    await waitForRoomInDay(DAY_ROOM_MS, (ms) => this.timeout(ms))
  })

  test('deletes one event from the week grid and keeps the other, across a reload', async ({
    app,
    page
  }) => {
    const suffix = Math.random().toString(36).slice(2, 8)
    const doomed = `DeleteTarget-${suffix}`
    const kept = `KeepEvent-${suffix}`

    await openCalendar(page)
    const invitation = page.getByTestId('calendar-page').getByTestId('calendar-invitation')
    await expect(invitation).toBeVisible()
    await invitation.getByRole('button', { name: 'Not now', exact: true }).click()
    await expect(invitation).toBeHidden()

    await switchView(page, 'Week')
    await createInWeek(page, doomed, 2)
    await createInWeek(page, kept, 5)
    await expect(chipIn(page, 'calendar-week-scroll', doomed)).toHaveCount(1)
    await expect(chipIn(page, 'calendar-week-scroll', kept)).toHaveCount(1)

    let doomedRecord: StoredEvent | undefined
    let keptRecord: StoredEvent | undefined
    await expect
      .poll(async () => {
        const events = await storedEvents(page)
        doomedRecord = events.find((event) => event.title === doomed)
        keptRecord = events.find((event) => event.title === kept)
        return Boolean(doomedRecord && keptRecord)
      })
      .toBe(true)
    if (!doomedRecord || !keptRecord) throw new Error('created events are not stored')
    const keptChipText = await chipIn(page, 'calendar-week-scroll', kept).innerText()

    // Opening the event shows its editor; Escape leaves it unchanged.
    await chipIn(page, 'calendar-week-scroll', doomed).click()
    const popover = page.getByTestId('event-edit-popover')
    await expect(popover).toHaveAttribute('aria-label', 'Edit calendar event')
    await expect(popover.getByPlaceholder('New Event')).toHaveValue(doomed)
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()

    await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection: 'delete' })
    await chipIn(page, 'calendar-week-scroll', doomed).click({ button: 'right' })
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText(doomed)
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(confirm).toBeHidden()

    const doomedId = doomedRecord.id
    const expectDeleted = async (): Promise<void> => {
      await expect
        .poll(async () => (await storedEvents(page)).some((event) => event.id === doomedId))
        .toBe(false)
      expect((await storedEvents(page)).find((event) => event.id === keptRecord?.id)).toEqual(
        keptRecord
      )
      await expect(chipIn(page, 'calendar-week-scroll', doomed)).toHaveCount(0)
      await expect(chipIn(page, 'calendar-week-scroll', kept)).toHaveCount(1)
      expect(await chipIn(page, 'calendar-week-scroll', kept).innerText()).toBe(keptChipText)

      await switchView(page, 'Day')
      await expect(chipIn(page, 'day-time-grid', kept)).toHaveCount(1)
      await expect(chipIn(page, 'day-time-grid', doomed)).toHaveCount(0)
      await switchView(page, 'Week')
    }

    await expectDeleted()

    await page.reload()
    await appReady(page)
    await openCalendar(page)
    await switchView(page, 'Week')
    await expectDeleted()
  })
})

// The day panel's calendar on the Journal tab in the running app (#3517), the cases Electron's
// T551 and T552 left empty (apps/desktop/tests/e2e/journal.e2e.ts:105,209,221,274). The month
// grid marks today, puts an activity dot on each written day of the month and none on a day
// nobody wrote. A written day's cell opens that day in the Journal tab with its text, Today
// returns to today, and stepping a month back and forward again keeps the dots.
import { ensureDayPanelOpen, navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { test, expect } from '../../harness/empty-vault'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'

interface Day {
  date: string
  /** The cell's accessible name, as the calendar formats it. */
  label: string
  /** The Journal breadcrumb for the day: year / month / day. */
  crumbs: string
}

interface MonthDays {
  today: Day
  written: [Day, Day]
  unwritten: Day
  thisMonth: string
  previousMonth: string
}

/** Today and three other days of this month, as the renderer's clock and the app's English see them. */
async function monthDays(page: Page): Promise<MonthDays> {
  return page.evaluate(() => {
    const pad = (n: number) => String(n).padStart(2, '0')
    const now = new Date()
    const day = (dayOfMonth: number) => {
      const date = new Date(now.getFullYear(), now.getMonth(), dayOfMonth)
      return {
        date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
        label: date.toLocaleDateString('en', { weekday: 'long', month: 'long', day: 'numeric' }),
        crumbs: `${date.getFullYear()}/${date.toLocaleDateString('en', { month: 'long' })}/${date.getDate()}`
      }
    }
    const others = [1, 2, 3, 4].filter((n) => n !== now.getDate()).map(day)
    const month = (offset: number) =>
      new Date(now.getFullYear(), now.getMonth() + offset, 1).toLocaleDateString('en', {
        month: 'long',
        year: 'numeric'
      })
    return {
      today: day(now.getDate()),
      written: [others[0], others[1]],
      unwritten: others[2],
      thisMonth: month(0),
      previousMonth: month(-1)
    }
  })
}

const PANEL = '[data-slot="day-panel-inner"]'
const DATE_NAV = 'nav[aria-label="Journal date navigation"]'
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'
/** A day cell's dots: the journal-activity dot and the notes dots share one hidden row. */
const DOT = 'span[aria-hidden="true"] > span.rounded-full'

test('the day panel calendar marks today and written days, and opens a day in the Journal tab', async ({
  page
}) => {
  await waitForAppReady(page)
  await vaultOpen(page)
  const days = await monthDays(page)
  const text = ['Planted the tomatoes.', 'Long call with Ada.']
  for (const [i, day] of days.written.entries()) {
    await invoke(page, 'journal_create_entry', { input: { date: day.date, content: text[i] } })
  }
  await navigateTo(page, 'journal')
  await ensureDayPanelOpen(page)

  const panel = page.locator(PANEL)
  const cell = (day: Day) => panel.getByRole('button', { name: day.label, exact: true })
  const nav = page.locator(DATE_NAV)
  const editor = page.locator(DAY_EDITOR).first()

  const dotsKept = async () => {
    for (const day of days.written) await expect(cell(day).locator(DOT).first()).toBeVisible()
    await expect(cell(days.unwritten).locator(DOT)).toHaveCount(0)
  }

  // Today is the panel's day when the Journal opens.
  await expect(panel.getByText(days.thisMonth, { exact: true })).toBeVisible()
  await expect(cell(days.today)).toHaveAttribute('aria-pressed', 'true')
  await expect(nav).toHaveText(`${days.today.crumbs}Today`)
  await dotsKept()

  // A written day's cell opens it in the Journal tab; today keeps its outline.
  const [first] = days.written
  await cell(first).click()
  await expect(cell(first)).toHaveAttribute('aria-pressed', 'true')
  await expect(nav).toHaveText(first.crumbs)
  await expect(editor).toContainText(text[0])
  await expect(cell(days.today)).toHaveAttribute('aria-pressed', 'false')
  await expect(cell(days.today)).toHaveCSS('border-top-width', '1px')
  await expect(cell(days.unwritten)).toHaveCSS('border-top-width', '0px')

  await cell(days.written[1]).click()
  await expect(nav).toHaveText(days.written[1].crumbs)
  await expect(editor).toContainText(text[1])

  // Leave the written day so its summary card doesn't cover Today in the first week.
  await editor.click()

  // Today returns the panel and the Journal tab to today.
  await panel.getByRole('button', { name: 'Go to today', exact: true }).click()
  await expect(cell(days.today)).toHaveAttribute('aria-pressed', 'true')
  await expect(nav).toHaveText(`${days.today.crumbs}Today`)

  // A month back and forward again keeps the written days' dots.
  await panel.getByRole('button', { name: 'Previous month', exact: true }).click()
  await expect(panel.getByText(days.previousMonth, { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Next month', exact: true }).click()
  await expect(panel.getByText(days.thisMonth, { exact: true })).toBeVisible()
  await dotsKept()
})

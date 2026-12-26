// The journal's month and year views in the running app (#3517), the cases Electron's T551 and
// T552 left empty (apps/desktop/tests/e2e/journal.e2e.ts:143,159,291,302). With days written on
// the 1st and 2nd of this month and the previous one, the header's "Previous month" and "Next
// month" move the heading and the listed days, whose rows show each day's preview; a month
// nobody wrote lists every past day as "No entry" and every future day as "Future"; a day row
// opens that day with its text. In the year view "Previous year" and "Next year" move the year,
// each month card counts its written days, the summary counts them all and their thousands of
// characters, and a month card opens that month.
//
// Everything is looked up in the journal's tab pane: the day panel, open by default
// (`App.tsx` `DayPanelProvider defaultOpen`), has a date picker with its own "Previous month".
import { navigateTo, SELECTORS, waitForAppReady } from '../../harness/app-helpers'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const DATE_NAV = 'nav[aria-label="Journal date navigation"]'

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

/** A month as the journal names it: `month` is 0-11 and wraps into the neighbouring years. */
interface Month {
  year: number
  month: number
}

const shift = ({ year, month }: Month, by: number): Month => {
  const index = year * 12 + month + by
  return { year: Math.floor(index / 12), month: ((index % 12) + 12) % 12 }
}

const longName = (month: number): string =>
  new Date(2000, month, 1).toLocaleString('en-US', { month: 'long' })

const shortName = (month: number): string =>
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month]

const daysIn = ({ year, month }: Month): number => new Date(year, month + 1, 0).getDate()

const isoDay = ({ year, month }: Month, day: number): string =>
  `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`

/** The renderer's month, as the journal page picks today. */
async function thisMonth(page: Page): Promise<Month> {
  return page.evaluate(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() }
  })
}

interface Seeded {
  current: Month
  previous: Month
  /** The written days' dates and texts. */
  days: { date: string; text: string }[]
}

/** The test vault's own day (`e2e/fixtures/test-vault/journal`), which counts in its year. */
const FIXTURE_DAYS = ['2025-01-01']

/** The `YYYY-MM` every date of `month` starts with. */
const prefix = (month: Month): string => isoDay(month, 1).slice(0, 7)

/** Writes the 1st and 2nd of this month and of the previous one. */
async function seedTwoMonths(page: Page): Promise<Seeded> {
  const current = await thisMonth(page)
  const previous = shift(current, -1)
  const days = [
    { date: isoDay(current, 1), text: 'Walked by the river.' },
    { date: isoDay(current, 2), text: 'Read a long book.' },
    { date: isoDay(previous, 1), text: 'Snow on the hills.' },
    { date: isoDay(previous, 2), text: 'Baked rye bread.' }
  ]
  for (const { date, text } of days) {
    await invoke(page, 'journal_create_entry', { input: { date, content: text } })
  }
  return { current, previous, days }
}

/** How many days of `year` (or of `month` of it, 0-11) hold an entry. */
const writtenIn = (seeded: Seeded, year: number, month?: number): number => {
  const start = month === undefined ? String(year) : prefix({ year, month })
  return [...seeded.days.map((day) => day.date), ...FIXTURE_DAYS].filter((date) =>
    date.startsWith(start)
  ).length
}

/** The day nav of the journal opened on today. */
async function openJournal(page: Page) {
  await navigateTo(page, 'journal')
  const nav = page.locator(DATE_NAV)
  await expect(page.locator(DAY_EDITOR).first()).toBeVisible()
  return nav
}

const pane = (page: Page) => page.locator(SELECTORS.tabPane)

const heading = (page: Page, name: string) => pane(page).getByRole('heading', { name, exact: true })

/** A day row of the month view, found by its preview. */
const dayRow = (page: Page, text: string) =>
  pane(page).getByRole('button').filter({ hasText: text })

const arrow = (page: Page, name: string) => pane(page).getByRole('button', { name, exact: true })

/** The heading names the month, and its rows list exactly its written days' previews. */
async function expectMonth(page: Page, seeded: Seeded, shown: Month): Promise<void> {
  await expect(heading(page, `${longName(shown.month)} ${shown.year}`)).toBeVisible()
  for (const { date, text } of seeded.days) {
    await expect(dayRow(page, text)).toHaveCount(date.startsWith(prefix(shown)) ? 1 : 0)
  }
}

test('month arrows move the heading and the listed days, and a day row opens that day', async ({
  page
}) => {
  await waitForAppReady(page)
  await vaultOpen(page)
  const seeded = await seedTwoMonths(page)
  const { current, previous } = seeded
  const nav = await openJournal(page)

  await nav.getByRole('button', { name: longName(current.month), exact: true }).click()
  await expectMonth(page, seeded, current)

  await arrow(page, 'Previous month').click()
  await expectMonth(page, seeded, previous)

  // A month nobody wrote, all past: each of its days is a row that says so.
  const unwritten = shift(current, -2)
  await arrow(page, 'Previous month').click()
  await expectMonth(page, seeded, unwritten)
  await expect(pane(page).getByText('No entry', { exact: true })).toHaveCount(
    daysIn(unwritten) - writtenIn(seeded, unwritten.year, unwritten.month)
  )

  await arrow(page, 'Next month').click()
  await expectMonth(page, seeded, previous)
  await arrow(page, 'Next month').click()
  await expectMonth(page, seeded, current)

  // The next month, all ahead: each of its days is a row marked as the future.
  const next = shift(current, 1)
  await arrow(page, 'Next month').click()
  await expectMonth(page, seeded, next)
  await expect(pane(page).getByText('Future', { exact: true })).toHaveCount(daysIn(next))

  // A row of a month the arrows reached opens its day with its text.
  await arrow(page, 'Previous month').click()
  await expectMonth(page, seeded, current)
  await arrow(page, 'Previous month').click()
  await expectMonth(page, seeded, previous)
  await dayRow(page, 'Snow on the hills.').click()
  await expect(page.locator(DAY_EDITOR).first()).toContainText('Snow on the hills.')
  await expect(nav).toHaveText(new RegExp(`^${previous.year}/${longName(previous.month)}/1$`))
  await expect(arrow(page, 'Previous month')).toHaveCount(0)
})

test('year arrows move the year and its totals, and a month card opens that month', async ({
  page
}) => {
  await waitForAppReady(page)
  await vaultOpen(page)
  const seeded = await seedTwoMonths(page)
  const { current } = seeded
  const written = (year: number, month?: number): number => writtenIn(seeded, year, month)
  const summary = (label: string) =>
    pane(page).locator('div.text-center').filter({ hasText: label })
  const card = (month: number, count: number) =>
    pane(page).getByRole('button', {
      name: new RegExp(`^${shortName(month)}\\s*${count} days?$`)
    })
  const expectYear = async (year: number) => {
    await expect(heading(page, String(year))).toBeVisible()
    for (let month = 0; month < 12; month++) {
      await expect(card(month, written(year, month))).toBeVisible()
    }
    await expect(summary('days with entries')).toHaveText(
      new RegExp(`^${written(year)}\\s*days with entries$`)
    )
  }

  const nav = await openJournal(page)
  await nav.getByRole('button', { name: String(current.year), exact: true }).click()
  await expectYear(current.year)
  // The year's few short days hold well under a thousand characters.
  await expect(summary('characters written')).toHaveText(/^0k\s*characters written$/)

  await arrow(page, 'Previous year').click()
  await expectYear(current.year - 1)
  await arrow(page, 'Next year').click()
  await expectYear(current.year)
  await arrow(page, 'Next year').click()
  await expectYear(current.year + 1)
  await arrow(page, 'Previous year').click()
  await expectYear(current.year)

  await card(current.month, written(current.year, current.month)).click()
  await expectMonth(page, seeded, current)
  await expect(arrow(page, 'Previous month')).toBeVisible()
})

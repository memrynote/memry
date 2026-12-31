// The journal's date navigation in the running app (#3517), the cases Electron's T551 left
// empty (apps/desktop/tests/e2e/journal.e2e.ts:112,131,143,180). The breadcrumb names the open
// day as year / month / day with a Today badge on today only. "Previous day" and "Next day"
// open the neighbouring days with their text, and a day nobody wrote opens empty and writes no
// file, not even when left, until it is typed into. The Year crumb opens the year, the Month
// crumb the month, and the month's back chevron returns to the year.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { browser } from '@wdio/globals'

import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

interface Entry {
  content: string
}

const DATE_NAV = 'nav[aria-label="Journal date navigation"]'

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

/** The renderer's days around today, as the journal page counts them, from `offsets[0]` on. */
async function daysFromToday(page: Page, offsets: number[]): Promise<string[]> {
  return page.evaluate((shifts) => {
    const pad = (n: number) => String(n).padStart(2, '0')
    return shifts.map((shift) => {
      const now = new Date()
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + shift)
      return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
    })
  }, offsets)
}

const monthName = (date: string): string =>
  new Date(2000, Number(date.slice(5, 7)) - 1, 1).toLocaleString('en-US', { month: 'long' })

const dayCrumbs = (date: string, isToday: boolean): string => {
  // The test vault's journal/2025-01-01.md adds a year jump after the Today badge on January 1.
  const yearJump = date.endsWith('-01-01') && date !== '2025-01-01' ? '2025' : ''
  return `${date.slice(0, 4)}/${monthName(date)}/${Number(date.slice(8))}${isToday ? 'Today' : ''}${yearJump}`
}

const entry = (page: Page, date: string) =>
  invoke<Entry | null>(page, 'journal_get_entry', { date })

/** The two WebDriver protocol commands `typeInDay` sends. */
interface ElementKeys {
  findElement(using: 'css selector', value: string): Promise<Record<string, string>>
  elementSendKeys(elementId: string, text: string): Promise<void>
}

/**
 * Types at the end of the day's text. WebKit's driver sends key actions to no editable
 * element, so the keys go to the editor itself (WebDriver Element Send Keys).
 */
async function typeInDay(page: Page, text: string): Promise<void> {
  await expect(page.locator(DAY_EDITOR).first()).toBeVisible()
  const driver = browser as unknown as ElementKeys
  const editor = await driver.findElement('css selector', DAY_EDITOR)
  await driver.elementSendKeys(Object.values(editor)[0], text)
}

test('Previous day and Next day walk the days, and a day nobody wrote stays unwritten', async ({
  page,
  testVaultPath
}) => {
  await waitForAppReady(page)
  await vaultOpen(page)
  const [yesterday, today, tomorrow, unwritten] = await daysFromToday(page, [-1, 0, 1, 2])
  const text = {
    [yesterday]: 'Rain all afternoon.',
    [today]: 'Coffee by the window.',
    [tomorrow]: 'Dentist at nine.'
  }
  for (const date of [yesterday, today, tomorrow]) {
    await invoke(page, 'journal_create_entry', { input: { date, content: text[date] } })
  }
  await navigateTo(page, 'journal')

  const nav = page.locator(DATE_NAV)
  const editor = page.locator(DAY_EDITOR).first()
  const step = (name: 'Previous day' | 'Next day') =>
    nav.getByRole('button', { name, exact: true }).click()

  await expect(editor).toContainText(text[today])
  await expect(nav).toHaveText(dayCrumbs(today, true))

  await step('Previous day')
  await expect(editor).toContainText(text[yesterday])
  await expect(nav).toHaveText(dayCrumbs(yesterday, false))

  await step('Next day')
  await expect(editor).toContainText(text[today])
  await expect(nav).toHaveText(dayCrumbs(today, true))
  await step('Next day')
  await expect(editor).toContainText(text[tomorrow])
  await expect(nav).toHaveText(dayCrumbs(tomorrow, false))

  // The unwritten day opens empty, and neither opening nor leaving it writes the day: leaving a
  // day saves typing not saved yet, and there is none.
  const file = join(testVaultPath, 'journal', `${unwritten}.md`)
  await step('Next day')
  await expect(nav).toHaveText(dayCrumbs(unwritten, false))
  await expect(editor).toHaveText('')
  await step('Previous day')
  await expect(editor).toContainText(text[tomorrow])
  expect(existsSync(file)).toBe(false)
  expect(await entry(page, unwritten)).toBeNull()

  // Its first typing writes it.
  await step('Next day')
  await expect(nav).toHaveText(dayCrumbs(unwritten, false))
  await expect(editor).toHaveText('')
  await typeInDay(page, 'A blank day, now written.')
  const saved = await pollUntil(
    async () =>
      (await entry(page, unwritten))?.content.includes('now written') ? true : undefined,
    { timeoutMs: 20_000 }
  )
  expect(saved).toBe(true)
  expect(existsSync(file)).toBe(true)

  // The Year crumb opens the open day's year.
  const year = unwritten.slice(0, 4)
  await nav.getByRole('button', { name: year, exact: true }).click()
  await expect(nav).toHaveText(year)
  await expect(page.getByText('days with entries', { exact: true })).toBeVisible()
  await expect(page.locator('.bn-editor')).toHaveCount(0)
})

test('the Month crumb opens the month, and its back chevron the year', async ({ page }) => {
  await waitForAppReady(page)
  await vaultOpen(page)
  const [today] = await daysFromToday(page, [0])
  const [year, month] = [today.slice(0, 4), monthName(today)]
  await invoke(page, 'journal_create_entry', { input: { date: today, content: 'Tea at four.' } })
  await navigateTo(page, 'journal')

  const nav = page.locator(DATE_NAV)
  await expect(page.locator(DAY_EDITOR).first()).toContainText('Tea at four.')
  await nav.getByRole('button', { name: month, exact: true }).click()
  await expect(nav).toHaveText(`${year}/${month}`)
  await expect(page.getByRole('heading', { name: `${month} ${year}`, exact: true })).toBeVisible()
  // The month lists the day by its preview; the day's editor is gone.
  await expect(page.getByText('Tea at four.', { exact: true })).toBeVisible()
  await expect(page.locator('.bn-editor')).toHaveCount(0)

  await nav.getByRole('button', { name: 'Go to year view', exact: true }).click()
  await expect(nav).toHaveText(year)
  await expect(nav.getByRole('button')).toHaveCount(0)
  await expect(page.getByText('days with entries', { exact: true })).toBeVisible()
})

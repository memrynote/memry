// The activity colour of a journal day in the running app (#3517). Electron's T552 "activity
// levels with colors" (apps/desktop/tests/e2e/journal.e2e.ts:244) asserted nothing. A day's level
// comes from its character count, 1..=100 -> 1, <=500 -> 2, <=1000 -> 3, else 4
// (`crates/memry-core/src/domain/journal_rules/mod.rs:75-84`). The month view paints each day's
// dot in that level's green (`journal-entry-list-item.tsx:40-46`), and the year view's month card
// fills its five dots with the month's average level, rounded (`pages/journal.tsx:468-473`, as
// Electron's `apps/desktop/src/renderer/src/pages/journal.tsx:462-467`). A save that takes a day
// past 100 characters moves its row from level 1 to level 2.
import { browser } from '@wdio/globals'

import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { vaultStatus } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

/** `HEATMAP_COLORS` 1..4 of the month and year views, as computed `background-color`. */
const LEVEL_COLOR = {
  1: 'rgb(155, 233, 168)', // #9be9a8
  2: 'rgb(64, 196, 99)', // #40c463
  3: 'rgb(48, 161, 78)', // #30a14e
  4: 'rgb(33, 110, 57)' // #216e39
} as const

/** The renderer's today, as the journal page picks it. */
async function today(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })
}

async function waitForVault(page: Page): Promise<void> {
  await waitForAppReady(page)
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
}

/** `label`, then words up to `length` characters. */
function body(label: string, length: number): string {
  return `${label} ${'lorem ipsum dolor '.repeat(Math.ceil(length / 18))}`.slice(0, length)
}

async function createDay(page: Page, date: string, content: string): Promise<void> {
  await page.evaluate((args) => window.__TAURI__.core.invoke('journal_create_entry', args), {
    input: { date, content }
  })
}

async function heatmapLevels(page: Page, year: number): Promise<[string, number][]> {
  const days = (await page.evaluate(
    (y) => window.__TAURI__.core.invoke('journal_get_heatmap', { year: y }),
    year
  )) as { date: string; level: number }[]
  return days.map((day) => [day.date, day.level])
}

async function openMonthView(page: Page): Promise<void> {
  const monthName = await page.evaluate(() => new Date().toLocaleString('en-US', { month: 'long' }))
  await page
    .locator('nav[aria-label="Journal date navigation"]')
    .getByRole('button', { name: monthName, exact: true })
    .click()
}

/** The activity dot of the month view row whose preview holds `label`. */
function rowDot(page: Page, label: string): Locator {
  return page.getByRole('button').filter({ hasText: label }).locator('span.rounded-full').first()
}

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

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

test('each activity level shows its colour in the month rows and the year card', async ({
  page
}) => {
  await waitForVault(page)
  const date = await today(page)
  const year = Number(date.slice(0, 4))
  const day = (n: number) => `${date.slice(0, 8)}0${n}`
  const days = [
    { date: day(1), label: 'Quiet day one.', length: 50 },
    { date: day(2), label: 'Busier day two.', length: 300 },
    { date: day(3), label: 'Long day three.', length: 800 },
    { date: day(4), label: 'Longest day four.', length: 1500 }
  ]
  for (const seeded of days) await createDay(page, seeded.date, body(seeded.label, seeded.length))

  expect(await heatmapLevels(page, year)).toEqual([
    [day(1), 1],
    [day(2), 2],
    [day(3), 3],
    [day(4), 4]
  ])

  await navigateTo(page, 'journal')
  await openMonthView(page)
  await expect(rowDot(page, 'Quiet day one.')).toHaveCSS('background-color', LEVEL_COLOR[1])
  await expect(rowDot(page, 'Busier day two.')).toHaveCSS('background-color', LEVEL_COLOR[2])
  await expect(rowDot(page, 'Long day three.')).toHaveCSS('background-color', LEVEL_COLOR[3])
  await expect(rowDot(page, 'Longest day four.')).toHaveCSS('background-color', LEVEL_COLOR[4])

  // The month's levels 1, 2, 3 and 4 average 2.5, which the card rounds to 3 for all five dots.
  await page.getByRole('button', { name: 'Go to year view' }).click()
  const card = page.getByRole('button').filter({ hasText: '4 days' })
  const dots = card.locator('span.rounded-full')
  await expect(dots).toHaveCount(5)
  for (const index of [0, 1, 2, 3, 4]) {
    await expect(dots.nth(index)).toHaveCSS('background-color', LEVEL_COLOR[3])
  }
})

test('a day saved past 100 characters moves from level 1 to level 2 in its row', async ({
  page
}) => {
  await waitForVault(page)
  const date = await today(page)
  const year = Number(date.slice(0, 4))
  const label = 'Short note for today.'
  await createDay(page, date, body(label, 60))

  await navigateTo(page, 'journal')
  await openMonthView(page)
  await expect(rowDot(page, label)).toHaveCSS('background-color', LEVEL_COLOR[1])

  await page.getByRole('button').filter({ hasText: label }).click()
  await expect(page.locator(DAY_EDITOR).first()).toContainText(label)
  await typeInDay(page, ' Then the evening walk went on along the river until it was dark.')
  const saved = await pollUntil(
    async () => {
      const levels = await heatmapLevels(page, year)
      return levels.some(([day, level]) => day === date && level === 2) ? true : undefined
    },
    { timeoutMs: 20_000 }
  )
  expect(saved).toBe(true)

  await openMonthView(page)
  await expect(rowDot(page, label)).toHaveCSS('background-color', LEVEL_COLOR[2])
})

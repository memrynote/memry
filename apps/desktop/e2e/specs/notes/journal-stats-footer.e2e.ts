// The journal's stats footer in the running app, ported from the Electron `journal` spec's
// `should show word count`, which asserted nothing. The footer is off by default
// (`useJournalSettings`); turned on from Settings > Modules > Journal or the journal settings
// group, it shows the open day's word and character counts, which follow the day's saved text,
// and the day's modified date. It belongs to the day view only, so the month view has none.
import { browser } from '@wdio/globals'

import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

interface Entry {
  content: string
  modifiedAt: string
}

/** The renderer's today, as the journal page picks it. */
async function today(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })
}

const entry = (page: Page, date: string) =>
  invoke<Entry | null>(page, 'journal_get_entry', { date })

async function openJournal(page: Page): Promise<void> {
  await waitForAppReady(page)
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
  await navigateTo(page, 'journal')
}

/** The two WebDriver protocol commands `typeInDay` sends. */
interface ElementKeys {
  findElement(using: 'css selector', value: string): Promise<Record<string, string>>
  elementSendKeys(elementId: string, text: string): Promise<void>
}

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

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

/** Waits until the day's saved text holds `text`, and returns the saved day. */
async function savedWith(page: Page, date: string, text: string): Promise<Entry> {
  const saved = await pollUntil(
    async () => {
      const day = await entry(page, date)
      return day?.content.includes(text) ? day : undefined
    },
    { timeoutMs: 20_000 }
  )
  expect(saved).toBeDefined()
  return saved as Entry
}

const footer = (page: Page) => page.locator('[aria-label="Document statistics"]') // journal:aria.documentStatistics

/** `journal:stats.modified`, with the date as the footer formats it in English. */
const modifiedLine = (page: Page, modifiedAt: string) =>
  page.evaluate(
    (iso) =>
      `Modified ${new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`,
    modifiedAt
  )

test('the stats footer is off by default and Settings > Journal turns it on for the day', async ({
  page
}) => {
  await openJournal(page)
  const date = await today(page)
  await typeInDay(page, 'Today I am testing the journal.')
  const saved = await savedWith(page, date, 'testing the journal')
  await expect(footer(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'Settings', exact: true }).click({ timeout: 30_000 })
  await page
    .getByTestId('settings-nav')
    .getByRole('button', { name: 'Modules', exact: true })
    .click()
  await page.getByRole('button', { name: 'Configure Journal', exact: true }).click()
  // settings:journal.showStatsFooter.label; the switch carries no name of its own.
  const toggle = page.locator('[data-settings-label="Show Stats Footer"] [role="switch"]')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect
    .poll(async () => {
      const journal = await invoke<{ showStatsFooter: boolean }>(page, 'settings_get_group', {
        group: 'journal'
      })
      return journal.showStatsFooter
    })
    .toBe(true)
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()

  await expect(footer(page)).toBeVisible({ timeout: 15_000 })
  await expect(footer(page).getByText('6 words', { exact: true })).toBeVisible()
  await expect(footer(page).getByText('31 chars', { exact: true })).toBeVisible()
  await expect(
    footer(page).getByText(await modifiedLine(page, saved.modifiedAt), { exact: true })
  ).toBeVisible()
})

test('the stats footer follows typing in the day and is not shown in the month view', async ({
  page
}) => {
  await openJournal(page)
  const date = await today(page)
  await invoke(page, 'settings_set_group', { group: 'journal', patch: { showStatsFooter: true } })
  await typeInDay(page, 'Today I am testing the journal.')
  await savedWith(page, date, 'testing the journal')
  await expect(footer(page).getByText('6 words', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(footer(page).getByText('31 chars', { exact: true })).toBeVisible()

  await typeInDay(page, ' More words here.')
  const saved = await savedWith(page, date, 'More words here.')
  // The counts of the day's saved text, as Electron's `countWords` and `content.length` take them.
  const words = saved.content.trim().split(/\s+/).length
  expect(words).toBeGreaterThan(6)
  await expect(footer(page).getByText(`${words} words`, { exact: true })).toBeVisible({
    timeout: 15_000
  })
  await expect(
    footer(page).getByText(`${saved.content.length} chars`, { exact: true })
  ).toBeVisible()

  // The day's breadcrumb: previous day, next day, year, month.
  await page.locator('nav[aria-label="Journal date navigation"] button').nth(3).click()
  await expect(page.getByRole('button', { name: 'Go to year view', exact: true })).toBeVisible()
  await expect(footer(page)).toHaveCount(0)
})

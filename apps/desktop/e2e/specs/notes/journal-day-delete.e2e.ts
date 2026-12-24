// Deleting a journal day from its page's confirm dialog (#3517), as Electron's journal page
// deletes a day (apps/desktop/src/renderer/src/pages/journal.tsx:1078). The day's file goes and the day
// panel's calendar drops the day's activity dot. The editor that held the deleted body is
// replaced by a fresh one, so the next keystroke makes a new day holding only what was typed
// after the delete, never the deleted body saved back. The result reads back after a restart.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { browser } from '@wdio/globals'

import { ensureDayPanelOpen, navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { restart } from '../../harness/tauri-lifecycle'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { vaultStatus } from '../../harness/vault-commands'
import { pollUntil, sleep } from '../../harness/wait'

const DELETED_BODY = 'This day gets deleted soon.'
const NEW_WORD = 'Afterwards'

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

/** The journal-activity dot of a day cell in the day panel's calendar. */
const ACTIVITY_DOT = 'span[class*="bg-emerald-500"], span[class*="bg-amber-500"]'

/** The two WebDriver protocol commands `typeInDay` sends. */
interface ElementKeys {
  findElement(using: 'css selector', value: string): Promise<Record<string, string>>
  elementSendKeys(elementId: string, text: string): Promise<void>
}

/** The renderer's today, as the journal page picks it, and its day panel cell's label. */
async function today(page: Page): Promise<{ date: string; cellLabel: string }> {
  return page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return {
      date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
      cellLabel: now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
    }
  })
}

async function dayBody(page: Page, date: string): Promise<string | null> {
  const day = (await page.evaluate(
    (d) => window.__TAURI__.core.invoke('journal_get_entry', { date: d }),
    date
  )) as { content: string } | null
  return day?.content ?? null
}

async function openJournal(page: Page): Promise<void> {
  await waitForAppReady(page)
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
  await navigateTo(page, 'journal')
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

test('a day deleted from its dialog is gone, and the next typing starts a new day', async ({
  app,
  page,
  testVaultPath
}) => {
  await openJournal(page)
  await ensureDayPanelOpen(page)
  const { date, cellLabel } = await today(page)
  const file = join(testVaultPath, 'journal', `${date}.md`)
  const todayDot = page
    .locator('[data-slot="day-panel-inner"]')
    .getByRole('button', { name: cellLabel, exact: true })
    .locator(ACTIVITY_DOT)

  await typeInDay(page, DELETED_BODY)
  expect(
    await pollUntil(
      async () => ((await dayBody(page, date))?.includes(DELETED_BODY) ? true : undefined),
      { timeoutMs: 20_000 }
    )
  ).toBe(true)
  expect(readFileSync(file, 'utf8')).toContain(DELETED_BODY)
  await expect(todayDot).toHaveCount(1)

  await page.getByTestId('journal-more-menu').click()
  await page.getByRole('option', { name: 'Delete entry', exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete journal entry' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(dialog).toHaveCount(0)

  expect(await pollUntil(async () => !existsSync(file), { timeoutMs: 20_000 })).toBe(true)
  expect(await dayBody(page, date)).toBeNull()
  await expect(todayDot).toHaveCount(0)
  // The editor that held the deleted body is gone: the day shows empty.
  await expect(page.locator('.bn-editor').first()).not.toContainText(DELETED_BODY)

  await typeInDay(page, NEW_WORD)
  expect(
    await pollUntil(async () => ((await dayBody(page, date)) === NEW_WORD ? true : undefined), {
      timeoutMs: 20_000
    })
  ).toBe(true)
  // Past the editor's 150 ms debounce and the 1 s save delay: no later save brought it back.
  await sleep(1_500)
  const recreated = readFileSync(file, 'utf8')
  expect(recreated).toContain(NEW_WORD)
  expect(recreated).not.toContain(DELETED_BODY)
  expect(await dayBody(page, date)).toBe(NEW_WORD)

  await restart(app)
  await openJournal(page)
  const editor = page.locator('.bn-editor').first()
  await expect(editor).toContainText(NEW_WORD)
  await expect(editor).not.toContainText(DELETED_BODY)
  expect(await dayBody(page, date)).toBe(NEW_WORD)
  const reopened = readFileSync(file, 'utf8')
  expect(reopened).toContain(NEW_WORD)
  expect(reopened).not.toContain(DELETED_BODY)
})

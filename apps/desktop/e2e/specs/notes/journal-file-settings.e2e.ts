// Settings > Modules > Journal decides where a day file is written and under what name
// (`pages/settings/journal-section.tsx`, Electron `apps/desktop/src/renderer/src/pages/settings/
// journal-section.tsx:74,283`): the folder and the date format are saved on blur through
// `vault_update_config`, a folder the journal cannot live in is refused with a toast and the
// field goes back, the preview names the file the next day lands in, and the default template
// is the body a new day starts from. Moving the existing days is the vault's
// (`memry-desktop-kernel/src/vault/config/settings.rs` `moved_for`); here no day file may be lost or
// doubled. Electron has no e2e for this section.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { browser } from '@wdio/globals'

import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

interface Entry {
  id: string
  content: string
}

interface VaultConfig {
  journalFolder: string
  journalDateFormat: string
}

/** The fixture vault's one day, `journal/2025-01-01.md`. */
const FIXTURE_DAY = '2025-01-01'
const FIXTURE_LINE = 'This is a test journal entry for E2E testing purposes.'

async function ready(page: Page): Promise<void> {
  await waitForAppReady(page)
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
}

/** The renderer's today, as the journal page picks it. */
const today = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })

const entry = (page: Page, date: string) =>
  invoke<Entry | null>(page, 'journal_get_entry', { date })

/** Every `.md` file of the vault outside `.memry`, relative to its root, `/`-separated. */
function markdownFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name)
    if (item.isDirectory()) return item.name === '.memry' ? [] : markdownFiles(root, path)
    return item.name.endsWith('.md') ? [relative(root, path).split('\\').join('/')] : []
  })
}

/** Settings > Modules > Journal, as a user opens it from the rail. */
async function openJournalSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByTestId('settings-view')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Modules', exact: true }).click()
  await page.getByRole('button', { name: 'Configure Journal', exact: true }).click()
  await expect(field(page, 'Journal Folder')).toBeVisible({ timeout: 10_000 })
}

const field = (page: Page, label: string) =>
  page.locator(`[data-settings-label="${label}"] input`).first()

/** Types `value` into a settings field and leaves it, which is when the section saves it. */
async function setField(page: Page, label: string, value: string): Promise<void> {
  const input = field(page, label)
  await input.fill(value)
  await expect(input).toHaveValue(value)
  await input.blur()
}

const vaultConfig = (page: Page) => invoke<VaultConfig>(page, 'vault_get_config')

/** The two WebDriver protocol commands `typeInDay` sends. */
interface ElementKeys {
  findElement(using: 'css selector', value: string): Promise<Record<string, string>>
  elementSendKeys(elementId: string, text: string): Promise<void>
}

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

/** Types at the end of the day's text; WebKit's driver sends key actions to no editable element. */
async function typeInDay(page: Page, text: string): Promise<void> {
  await expect(page.locator(DAY_EDITOR).first()).toBeVisible({ timeout: 20_000 })
  const driver = browser as unknown as ElementKeys
  const editor = await driver.findElement('css selector', DAY_EDITOR)
  await driver.elementSendKeys(Object.values(editor)[0], text)
}

test('the journal folder and date format name the file a day is written to', async ({
  app,
  page,
  testVaultPath
}) => {
  test.slow()
  await ready(page)
  const date = await today(page)
  const name = date.replaceAll('-', '.')
  const before = markdownFiles(testVaultPath)
  expect(before).toContain(`journal/${FIXTURE_DAY}.md`)

  await openJournalSettings(page)
  // A folder the vault cannot hold (a drive on Windows) is refused, and the field goes back.
  await setField(page, 'Journal Folder', 'D:/Diary')
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: "The journal can't be kept" })
  ).toBeVisible({ timeout: 10_000 })
  await expect(field(page, 'Journal Folder')).toHaveValue('journal')
  expect(await vaultConfig(page)).toMatchObject({ journalFolder: 'journal' })

  await setField(page, 'Journal Folder', 'diary')
  await expect.poll(async () => (await vaultConfig(page)).journalFolder).toBe('diary')
  await setField(page, 'Date Format', 'YYYY.MM.DD')
  await expect.poll(async () => (await vaultConfig(page)).journalDateFormat).toBe('YYYY.MM.DD')
  const preview = page.getByTestId('journal-preview-path')
  await expect(preview).toHaveText(`diary/${name}.md`)

  // The existing day moved with the setting: one file, at its new name, nothing left behind.
  const moved = `diary/${FIXTURE_DAY.replaceAll('-', '.')}.md`
  const afterMove = before.map((path) => (path === `journal/${FIXTURE_DAY}.md` ? moved : path))
  expect(markdownFiles(testVaultPath).toSorted()).toEqual(afterMove.toSorted())
  expect(readFileSync(join(testVaultPath, moved), 'utf8')).toContain(FIXTURE_LINE)
  expect((await entry(page, FIXTURE_DAY))?.content).toContain(FIXTURE_LINE)

  await navigateTo(page, 'journal')
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
  await typeInDay(page, 'Written under the new folder and name.')
  const file = join(testVaultPath, 'diary', `${name}.md`)
  const text = await pollUntil(
    async () => {
      if (!existsSync(file)) return undefined
      const read = readFileSync(file, 'utf8')
      return read.includes('Written under the new folder and name.') ? read : undefined
    },
    { timeoutMs: 20_000 }
  )
  expect(text).toMatch(/^---\n/)
  expect(text).toContain(`date: '${date}'`)
  expect((await entry(page, date))?.id).toBe(`j${date}`)
  const month = await invoke<{ date: string }[]>(page, 'journal_get_month_entries', {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7))
  })
  expect(month.map((day) => day.date)).toContain(date)
  // One new day file, at the path the preview named; no other file appeared or went.
  expect(markdownFiles(testVaultPath).toSorted()).toEqual(
    [...afterMove, `diary/${name}.md`].toSorted()
  )

  await restart(app)
  await ready(page)
  expect(await vaultConfig(page)).toMatchObject({
    journalFolder: 'diary',
    journalDateFormat: 'YYYY.MM.DD'
  })
  await navigateTo(page, 'journal')
  await expect(page.locator('.bn-editor').first()).toContainText(
    'Written under the new folder and name.',
    { timeout: 20_000 }
  )
  expect(existsSync(join(testVaultPath, 'journal', `${date}.md`))).toBe(false)
})

test('a new day starts from the default template picked in Settings', async ({
  page,
  testVaultPath
}) => {
  await ready(page)
  const date = await today(page)
  expect(await entry(page, date)).toBeNull()
  const templateName = `Day template ${Math.random().toString(36).slice(2, 8)}`
  const template = await invoke<{ id: string }>(page, 'templates_create', {
    input: { name: templateName, content: '## Gratitude\n\nThree things from the template.' }
  })

  await openJournalSettings(page)
  await page.locator('[data-settings-label="Template"] [role="combobox"]').first().click()
  await page.getByRole('option', { name: templateName }).click()
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Default template updated' })
  ).toBeVisible({ timeout: 10_000 })
  expect(
    await invoke<{ defaultTemplate?: string | null }>(page, 'settings_get_group', {
      group: 'journal'
    })
  ).toMatchObject({ defaultTemplate: template.id })

  await navigateTo(page, 'journal')
  await expect(page.locator('.bn-editor').first()).toContainText(
    'Three things from the template.',
    { timeout: 20_000 }
  )
  const saved = await pollUntil(
    async () => {
      const day = await entry(page, date)
      return day?.content.includes('Three things from the template.') ? day : undefined
    },
    { timeoutMs: 20_000 }
  )
  expect(saved?.content).toContain('Gratitude')
  const file = join(testVaultPath, 'journal', `${date}.md`)
  expect(
    await pollUntil(
      async () =>
        existsSync(file) && readFileSync(file, 'utf8').includes('Three things from the template.'),
      { timeoutMs: 20_000 }
    )
  ).toBe(true)
})

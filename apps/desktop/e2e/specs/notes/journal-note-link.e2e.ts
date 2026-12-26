// A link from a journal day to a note, ported from Electron's "should link to notes from journal"
// (`apps/desktop/tests/e2e/journal.e2e.ts:317-329`), which typed `[[Sample Project]]` into the day
// and asserted nothing. The day's own editor (`pages/journal.tsx`) renders `[[Sample Project]]` as
// a chip with the note's title and `[[Sample Project|alias]]` as one with the alias; a click opens
// the note in a tab (Electron `apps/desktop/src/renderer/src/pages/journal.tsx:926`). The day file
// keeps both links as written through the open and a save of the day.
//
// The day is seeded, not typed: `[[` typed over WebDriver is unreliable in WKWebView. The link
// targets the fixture vault's `notes/sample-project.md`, the note Electron's spec linked to; a
// second note with that title would make the link's target ambiguous. A note's title is its file
// name, not its frontmatter `title:` (Electron `vault/frontmatter.ts` `extractTitleFromPath`,
// core `domain/notes/identity.rs`), so the note is `sample-project`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { browser } from '@wdio/globals'

import { navigateTo, SELECTORS } from '../../harness/app-helpers'
import { getNoteByPath, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { pollUntil } from '../../harness/wait'

const TITLE = 'sample-project'
const PLAIN_LINE = `Referencing [[${TITLE}]] in journal.`
const ALIAS_LINK = `[[${TITLE}|the plan]]`

/** The renderer's today, as the journal page picks it. */
const today = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

/** The two WebDriver protocol commands `typeInDay` sends. */
interface ElementKeys {
  findElement(using: 'css selector', value: string): Promise<Record<string, string>>
  elementSendKeys(elementId: string, text: string): Promise<void>
}

/** WebKit's driver sends key actions to no editable element, so the keys go to the editor. */
async function typeInDay(text: string): Promise<void> {
  const driver = browser as unknown as ElementKeys
  const editor = await driver.findElement('css selector', DAY_EDITOR)
  await driver.elementSendKeys(Object.values(editor)[0], text)
}

test('a journal day links to a note by title and by alias, and its file keeps both links', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const target = await pollUntil(
    async () => (await getNoteByPath(page, 'notes/sample-project.md')) ?? undefined,
    { timeoutMs: 30_000 }
  )
  expect(target?.title).toBe(TITLE)
  const date = await today(page)
  const file = join(testVaultPath, 'journal', `${date}.md`)
  await invoke(page, 'journal_create_entry', {
    input: { date, content: `${PLAIN_LINE}\n\nAlso ${ALIAS_LINK} here.\n` }
  })
  const written = readFileSync(file, 'utf8')
  expect(written).toContain(PLAIN_LINE)
  expect(written).toContain(`Also ${ALIAS_LINK} here.`)

  await navigateTo(page, 'journal')
  const editor = page.locator(DAY_EDITOR).first()
  await expect(editor).toContainText('Referencing')
  const chip = (alias: string) =>
    editor.locator(`[data-wiki-link][data-target="${TITLE}"][data-alias="${alias}"]`)
  await expect(editor.locator('[data-wiki-link]')).toHaveCount(2)
  const plain = chip('')
  await expect(plain).toHaveText(TITLE)
  await expect(chip('the plan')).toHaveText('the plan')
  await expect(editor.locator('.wiki-link-broken')).toHaveCount(0, { timeout: 15_000 })
  expect(await editor.innerText()).not.toContain('[[')

  // The open leaves the links as written, and so does a save of the day.
  await typeInDay(' Written back.')
  await expect
    .poll(() => readFileSync(file, 'utf8'), { timeout: 20_000 })
    .toContain('Written back.')
  const saved = readFileSync(file, 'utf8')
  expect(saved).toContain(PLAIN_LINE)
  expect(saved).toContain(ALIAS_LINK)

  await plain.click()
  await expect(page.locator(SELECTORS.tab).filter({ hasText: TITLE })).toBeVisible({
    timeout: 15_000
  })
  await expect(page.locator(SELECTORS.noteTitle).first()).toHaveValue(TITLE)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  const after = readFileSync(file, 'utf8')
  expect(after).toContain(PLAIN_LINE)
  expect(after).toContain(ALIAS_LINK)
})

// Markdown typed into a journal day reaches the day's file as written, ported from Electron's
// `journal.e2e.ts` T550 "should support markdown formatting in journal" (:71-89), which typed the
// same five lines and asserted nothing. The input rules turn `# `, `- `, `**…**`, `## ` and `*…*`
// into a heading, a list, bold, a second heading and italic, and the save writes them back as the
// note write-back does (`vault-markdown-fidelity-editor.e2e.ts`): a tight `-` list, `**` bold and
// `*` italic, blocks one blank line apart. A day's file is `serializeJournalEntry`'s (Electron
// `main/vault/journal.ts:159`): the block, then the trimmed body and one line end, the block
// keeping its `date`. After a restart the reopened day shows the heading, list and marks, and
// opening it writes nothing to the file.
import { join } from 'node:path'

import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { typeInEditor } from '../../harness/editor'
import type { Page } from '../../harness/pw-compat/page'
import { readWithMtime } from '../../harness/seeded-note'
import { vaultBody } from '../../harness/table'
import { gracefulClose, restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { vaultStatus } from '../../harness/vault-commands'
import { pollUntil, sleep } from '../../harness/wait'

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

/** The renderer's today, as the journal page picks it. */
const today = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })

async function openJournal(page: Page): Promise<void> {
  await waitForAppReady(page)
  expect(await pollUntil(async () => (await vaultStatus(page)).isOpen, { timeoutMs: 30_000 })).toBe(
    true
  )
  await navigateTo(page, 'journal')
  await expect(page.locator(DAY_EDITOR).first()).toBeVisible()
}

/** Electron's five lines, its `\n` as Enter; the empty item after the list turns into the next block. */
const TYPED = [
  '# Morning Reflection',
  '- First task completed',
  '- **Important** meeting at 2pm',
  '',
  '## Afternoon',
  'Working on *project* updates.'
]

const BODY =
  '# Morning Reflection\n\n' +
  '- First task completed\n' +
  '- **Important** meeting at 2pm\n\n' +
  '## Afternoon\n\n' +
  'Working on *project* updates.\n'

test('markdown typed into a day is written to its file as typed, and reopens unchanged', async ({
  app,
  page,
  testVaultPath
}) => {
  await openJournal(page)
  const date = await today(page)
  const rel = join('journal', `${date}.md`)
  const file = join(testVaultPath, rel)

  await page.locator(DAY_EDITOR).first().click()
  for (const [index, line] of TYPED.entries()) {
    if (index > 0) await page.keyboard.press('Enter')
    // One character per input, so each closing `*` and space reaches the input rules as typed.
    await typeInEditor(page, line)
  }

  await expect.poll(() => vaultBody(testVaultPath, rel), { timeout: 30_000 }).toBe(BODY)
  const written = readWithMtime(file).bytes
  expect(written.startsWith('---\n')).toBe(true)
  expect(written.slice(0, -BODY.length)).toContain(`\ndate: '${date}'\n`)

  await restart(app)
  // Read before the journal opens: the restart's quit ran every pending save.
  const baseline = readWithMtime(file)
  expect(baseline.bytes).toBe(written)

  await openJournal(page)
  const day = page.locator(DAY_EDITOR).first()
  await expect(day.locator('h1')).toHaveText('Morning Reflection')
  // BlockNote draws a list item as a block of its own type, not as `ul > li`.
  await expect(day.locator('[data-content-type="bulletListItem"]')).toHaveCount(2)
  await expect(day.locator('[data-content-type="bulletListItem"] strong')).toHaveText('Important')
  await expect(day.locator('h2')).toHaveText('Afternoon')
  await expect(day.locator('em')).toHaveText('project')

  // Past the editor's 150 ms debounce and the 1 s save delay, then a quit that runs every pass
  // still scheduled: whatever opening the day wrote is on disk.
  await sleep(1_500)
  await gracefulClose(app)
  expect(readWithMtime(file)).toEqual(baseline)
})

// Settings > General "Restore session on start" (#6765). Off: a relaunch does not bring the
// previous tabs back. On is covered by specs/shell/tab-session-restore.
import { SELECTORS } from '../../harness/app-helpers'
import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { createNote, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart } from '../../harness/tauri-lifecycle'
import { sleep } from '../../harness/wait'

const KEY_PREFIX = 'memry_tab_state:'

const storedTabStates = (page: Page): Promise<string[]> =>
  page.evaluate((prefix: string) => {
    const found: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) found.push(localStorage.getItem(key) ?? '')
    }
    return found
  }, KEY_PREFIX)

const tabTitles = (page: Page): Promise<string[]> =>
  page.evaluate(
    (selector: string) =>
      Array.from(document.querySelectorAll(selector)).map((tab) => tab.textContent ?? ''),
    SELECTORS.tab
  )

test('with "Restore session on start" off, a relaunch does not restore the previous tabs', async ({
  app,
  page
}) => {
  test.slow()
  await vaultOpen(page)
  const written = await page.evaluate(() =>
    window.api.settings.setTabSettings({ restoreSessionOnStart: false })
  )
  expect((written as { success: boolean }).success).toBe(true)

  const title = `Not Restored ${Math.random().toString(36).slice(2, 8)}`
  const note = await createNote(page, { title, content: 'Body.' })
  await openNoteByHandle(page, { id: note.id, title })
  await expect
    .poll(async () => (await storedTabStates(page)).some((raw) => raw.includes(title)))
    .toBe(true)

  await restart(app)

  await vaultOpen(page)
  await expect
    .poll(async () => (await tabTitles(page)).length, { timeout: 30_000 })
    .toBeGreaterThan(0)
  // An absence check: the restore runs right after the feature flags load, so give a wrong
  // restore time to land before reading the tabs.
  await sleep(3_000)
  expect((await tabTitles(page)).some((text) => text.includes(title))).toBe(false)
})

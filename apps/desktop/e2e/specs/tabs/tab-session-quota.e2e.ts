// A tab-state save that hits the localStorage quota tells the user once, with the quota wording,
// and the saver keeps working once space frees up (#3547 Step 30). Electron covers the same
// behaviour in its unit test "reports a quota failure to the user and keeps saving afterwards"
// (apps/desktop/src/renderer/src/contexts/tabs/persistence/persistence.test.tsx:600) over the
// handler in contexts/tabs/persistence/hooks.ts:141. This spec fills the real webview store, so the
// engine's own QuotaExceededError reaches that handler.
import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { createNote, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

const KEY_PREFIX = 'memry_tab_state:'
const FILLER_PREFIX = 'e2e-quota-filler:'
// packages/i18n/src/locales/en/common.json: tabs.persistence.saveFailed / saveFailedQuota.
const SAVE_FAILED = 'Your open tabs are no longer being saved'
const SAVE_FAILED_QUOTA = 'This session is too large to store.'

const storedTabStates = (page: Page): Promise<string[]> =>
  page.evaluate((prefix: string) => {
    const found: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) found.push(localStorage.getItem(key) ?? '')
    }
    return found
  }, KEY_PREFIX)

const tabStateHolds = async (page: Page, title: string): Promise<boolean> =>
  (await storedTabStates(page)).some((raw) => raw.includes(title))

/**
 * Writes filler keys, halving the chunk on each refusal, until not even one more character fits.
 * Returns the refusal's name, or null when 64 MiB went in without one.
 */
const fillLocalStorage = (page: Page): Promise<string | null> =>
  page.evaluate((prefix: string) => {
    let size = 1 << 20
    let written = 0
    let refusal: string | null = null
    for (let i = 0; size >= 1 && written < 64 << 20; i++) {
      try {
        localStorage.setItem(`${prefix}${i}`, 'x'.repeat(size))
        written += size
      } catch (error) {
        refusal = (error as { name?: string }).name ?? String(error)
        size = Math.floor(size / 2)
      }
    }
    return refusal
  }, FILLER_PREFIX)

const freeLocalStorage = (page: Page): Promise<void> =>
  page.evaluate((prefix: string) => {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  }, FILLER_PREFIX)

async function openNewNote(page: Page, title: string): Promise<void> {
  const note = await createNote(page, { title, content: 'Body.' })
  await openNoteByHandle(page, { id: note.id, title })
}

test.describe('tab session quota', () => {
  test('reports a quota failure to the user and keeps saving afterwards', async ({ page }) => {
    test.slow()
    await vaultOpen(page)
    const suffix = Math.random().toString(36).slice(2, 8)

    const first = `Quota First ${suffix}`
    await openNewNote(page, first)
    await expect.poll(() => tabStateHolds(page, first)).toBe(true)

    expect(await fillLocalStorage(page)).toMatch(/^(QuotaExceededError|QUOTA_EXCEEDED_ERR)$/)

    // A second (non-preview) tab adds a whole tab entry, past the few bytes left.
    const blocked = `Quota Blocked ${suffix}`
    await openNewNote(page, blocked)

    const toast = page.locator(`[data-sonner-toast]:has-text("${SAVE_FAILED}")`)
    await expect(toast).toBeVisible()
    await expect(toast).toContainText(SAVE_FAILED_QUOTA)
    await expect(toast).toHaveCount(1)
    expect(await tabStateHolds(page, blocked)).toBe(false)

    // One failure must not wedge the saver: with space back, the next change is written.
    await freeLocalStorage(page)
    const after = `Quota After ${suffix}`
    await openNewNote(page, after)
    await expect.poll(() => tabStateHolds(page, after)).toBe(true)
  })
})

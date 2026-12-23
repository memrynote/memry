// A markdown file over 1 MiB is a large-file note: listed with no body, never parsed, never put
// on a CRDT or the outbox (`crates/memry-core/src/domain/notes/large_file.rs`), and shown in the
// read-only virtualized viewer (`components/note/large-file-viewer.tsx`) instead of the editor.
// Electron has no spec for it; it decides the class in
// electron-final:src/main/vault/ingest-backfill.ts:216 and shows the same viewer
// (apps/desktop/src/renderer/src/components/note/large-file-viewer.tsx:82). The data-loss seam
// is a write: the editor path must never rewrite such a file, so its sha256 is compared after
// the app lists it, after it is opened and searched, after 3 s idle and after a restart. Find
// goes through the viewer's own bar (`openLargeFileFindRef`, pages/note.tsx:605-611), which
// scrolls the matched row into the viewer. Cut under 1 MiB outside the app, the same note
// opens in the editor (`left_class`).
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  chooseFromNoteMenu,
  getNote,
  listedNotes,
  NOTE_EDITOR,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { pollUntil, sleep } from '../../harness/wait'

const TIMEOUT = { timeout: 30_000 }
const VIEWER = '[data-testid="large-file-viewer"]'
/** 40 000 lines of 32 bytes: 1.22 MiB, over the 1 MiB note ceiling (`NOTE_MAX_BYTES`). */
const LINES = 40_000
/** The 1-based line the unique token sits on. */
const TOKEN_LINE = 20_000

const sha256 = (absPath: string): string =>
  createHash('sha256').update(readFileSync(absPath)).digest('hex')

/** `count` short lines, frontmatter-less, `token` on line `TOKEN_LINE` when it is in range. */
function lines(count: number, token: string): string {
  const out: string[] = []
  for (let line = 1; line <= count; line++) {
    const number = String(line).padStart(5, '0')
    out.push(line === TOKEN_LINE ? `row ${number} ${token}` : `row ${number} lorem ipsum dolor sit`)
  }
  return `${out.join('\n')}\n`
}

async function sizeClassOf(page: Page, id: string): Promise<string | undefined> {
  const note = (await getNote(page, id)) as { sizeClass?: string } | null
  return note?.sizeClass
}

/** Whether the row of 0-based `index` is drawn inside the viewer's box. */
const rowInViewer = (page: Page, index: number): Promise<boolean> =>
  page.evaluate(
    ([viewerSelector, row]: [string, number]) => {
      const viewer = document.querySelector(viewerSelector)
      const element = viewer?.querySelector(`[data-index="${row}"]`)
      if (!viewer || !element) return false
      const box = viewer.getBoundingClientRect()
      const rect = element.getBoundingClientRect()
      return rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom
    },
    [VIEWER, index]
  )

test('a file over 1 MiB opens read-only in the large-file viewer and is never rewritten', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const stamp = Date.now().toString(36)
  const title = `large-log-${stamp}`
  const path = `notes/${title}.md`
  const absPath = join(testVaultPath, path)
  const token = `needle-${stamp}`
  writeFileSync(absPath, lines(LINES, token))
  const hash = sha256(absPath)

  const listed = await pollUntil(
    async () => (await listedNotes(page)).find((note) => note.path === path),
    { timeoutMs: 60_000 }
  )
  if (!listed) throw new Error(`${path} was not listed within 60 s`)
  const id = listed.id
  await expect.poll(() => sizeClassOf(page, id), TIMEOUT).toBe('large-file')
  expect(sha256(absPath)).toBe(hash)

  await openFromSidebar(page, { id, path, title })
  const viewer = page.locator(VIEWER)
  await expect(viewer).toBeVisible(TIMEOUT)
  await expect(viewer.locator('[data-index="0"]')).toContainText('row 00001', TIMEOUT)
  // Nothing to type into: no editor on the page, nothing editable in the viewer.
  await expect(page.locator(NOTE_EDITOR)).toHaveCount(0)
  await expect(viewer.locator('[contenteditable="true"]')).toHaveCount(0)

  await chooseFromNoteMenu(page, 'Find…')
  const find = page.getByRole('textbox', { name: 'Find, replace, ask...' })
  await expect(find).toBeVisible()
  await find.fill(token)
  const hit = viewer.locator(`[data-index="${TOKEN_LINE - 1}"]`)
  await expect(hit.locator('mark')).toHaveText(token, TIMEOUT)
  await expect.poll(() => rowInViewer(page, TOKEN_LINE - 1), TIMEOUT).toBe(true)
  await page.keyboard.press('Escape')
  expect(sha256(absPath)).toBe(hash)

  await sleep(3000)
  expect(sha256(absPath)).toBe(hash)

  await restart(app)
  await vaultOpen(page)
  await openFromSidebar(page, { id, path, title })
  await expect(page.locator(VIEWER)).toBeVisible(TIMEOUT)
  await expect(page.locator(NOTE_EDITOR)).toHaveCount(0)
  await sleep(3000)
  expect(sha256(absPath)).toBe(hash)

  // Cut under the ceiling by another program: the same note becomes an editable one.
  writeFileSync(absPath, lines(100, token))
  await expect.poll(() => sizeClassOf(page, id), TIMEOUT).toBe('note')
  await openFromSidebar(page, { id, path, title })
  await expect(page.locator(NOTE_EDITOR).first()).toContainText('row 00001', TIMEOUT)
  await expect(page.locator(VIEWER)).toHaveCount(0)
})

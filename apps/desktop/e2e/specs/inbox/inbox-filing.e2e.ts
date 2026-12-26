// Filing an inbox capture from its detail panel (T547/T558). Electron's cases
// (`apps/desktop/tests/e2e/inbox.e2e.ts:191-264`, `integration.e2e.ts:33-130`) looked for a context
// menu and a `convert-to-note` button that no longer exist and ended in `expect(true)`. Here every
// case files through the panel's "File to" picker and footer button and reads the outcome back:
// the toast (`inbox-list-view.tsx` file mutation), the list, the vault files and the inbox
// commands.
// - A text capture becomes a note in the picked folder (`inbox_items/filing.rs`), and stays one
//   note filed once after a restart.
// - A file capture filed into a folder is copied there under its filed name with no note
//   (`inbox_items/link_file.rs` `file_binary`). Linked to a note, "Image lands as"
//   (`filing-section.tsx` `image-filing-mode`) picks a `[[name]]` line under the note's
//   `## Inbox Captures` or an embed, and "Don't ask again" skips the choice for the next image.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { navigateTo } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { PNG_BYTES } from '../../harness/attachments'
import { INBOX_PANEL as PANEL, openInboxItem } from '../../harness/inbox'
import { createNote, listedNotes } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

/** The fields of `inbox_get`'s `InboxItemView` this spec reads. */
interface InboxItem {
  id: string
  type: string
  attachmentPath: string | null
  filedAt: string | null
  filedTo: string | null
  filedAction: string | null
}

interface CaptureResponse {
  success: boolean
  item: InboxItem | null
  error?: string | null
}

interface FilingHistoryEntry {
  itemId: string
  filedTo: string
  filedAction: string
}

const getItem = (page: Page, id: string) => invoke<InboxItem | null>(page, 'inbox_get', { id })

const listedInboxIds = async (page: Page): Promise<string[]> =>
  (await invoke<{ items: Array<{ id: string }> }>(page, 'inbox_list', { input: {} })).items.map(
    (item) => item.id
  )

function captured(response: CaptureResponse): InboxItem {
  expect(response.error ?? null).toBeNull()
  expect(response.success).toBe(true)
  return response.item as InboxItem
}

async function captureText(page: Page, content: string): Promise<InboxItem> {
  return captured(await invoke<CaptureResponse>(page, 'inbox_capture_text', { input: { content } }))
}

/** `inbox_capture_image` with the bytes as the raw body, as `inboxService.captureImage` sends it. */
async function captureImage(page: Page, filename: string): Promise<InboxItem> {
  const response = await page.evaluate(
    ([name, base64]: [string, string]) => {
      const binary = atob(base64)
      const body = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) body[i] = binary.charCodeAt(i)
      return window.__TAURI__.core.invoke('inbox_capture_image', body, {
        headers: { 'x-memry-meta': JSON.stringify({ filename: name, mimeType: 'image/png' }) }
      }) as Promise<CaptureResponse>
    },
    [filename, Buffer.from(PNG_BYTES).toString('base64')] as [string, string]
  )
  return captured(response)
}

/** Opens the inbox and the detail panel of capture `id`, at rest. */
async function openItem(page: Page, id: string): Promise<void> {
  await navigateTo(page, 'inbox')
  await openInboxItem(page, id)
}

/**
 * `openItem` for an image capture, then waits for the preview to decode. The `<img>`
 * (`content-section.tsx` `ImagePreview`) has no size until then, and the 1x1 PNG at `w-full` then
 * grows the content area by up to 400 px and pushes the "Image lands as" chips down. A click
 * sampled before that lands where the chip was (Windows: the link chip stayed unpressed).
 */
async function openImageItem(page: Page, id: string): Promise<void> {
  await openItem(page, id)
  await expect
    .poll(() =>
      page
        .locator(`${PANEL} img`)
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
    )
    .toBe(true)
}

/** The panel's "File to" row. */
const folderPicker = (page: Page) => page.locator(`${PANEL} button[title="File to"]`)

/** The footer's file button; its title is the keyboard hint. */
const fileButton = (page: Page) => page.locator(`${PANEL} button[title$="Esc close"]`)

/** Creates `folder` from the picker's "Search or create with /..." field, which selects it. */
async function createFolderInPicker(page: Page, folder: string): Promise<void> {
  await folderPicker(page).click()
  const search = page.getByPlaceholder('Search or create with /...')
  await search.fill(folder)
  await expect(
    page.locator('[data-radix-popper-content-wrapper] button').filter({
      hasText: `Create "${folder}"`
    })
  ).toBeVisible()
  await search.press('Enter')
  await expect(folderPicker(page)).toHaveAttribute('aria-label', `File to: ${folder}`)
}

/** Picks the vault root in the picker's folder list. */
async function pickRoot(page: Page): Promise<void> {
  await folderPicker(page).click()
  await page
    .locator('[data-radix-popper-content-wrapper] button')
    .filter({ hasText: 'Notes (root)' })
    .click()
  await expect(fileButton(page)).toContainText('File to Notes (root)')
}

/** Links the note titled `title` through the panel's "Link to note" search. */
async function linkNote(page: Page, title: string): Promise<void> {
  await page.locator(`${PANEL} [aria-label="Search notes to link or create"]`).fill(title)
  await page.getByRole('option', { name: title, exact: true }).click()
  await expect(
    page.locator(`${PANEL} [aria-label="Linked notes"] [role="listitem"]`).filter({
      hasText: title
    })
  ).toHaveCount(1)
}

async function expectToast(page: Page, text: string): Promise<void> {
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: text }).first()).toBeVisible({
    timeout: 15_000
  })
}

const markdownIn = (dir: string): string[] =>
  readdirSync(dir).filter((name) => name.endsWith('.md'))

const visibleFilesIn = (dir: string): string[] =>
  readdirSync(dir).filter((name) => !name.startsWith('.'))

/** The first line under the file's `## Inbox Captures` heading that is not blank. */
function firstInboxCapture(file: string): string | undefined {
  const lines = readFileSync(file, 'utf8').split('\n')
  const heading = lines.indexOf('## Inbox Captures')
  expect(heading).toBeGreaterThanOrEqual(0)
  return lines.slice(heading + 1).find((line) => line.trim() !== '')
}

test.describe('a text capture filed as a note', () => {
  const LINES = [
    'Harbor walk plan',
    'Meet at the **east pier** at seven',
    '- rope and _two_ hooks',
    '- the tide table',
    '> bring a flask'
  ]
  const FOLDER = 'Harbor Plans'

  test('files into the picked folder as one note that keeps every line, also after a restart', async ({
    app,
    page,
    testVaultPath
  }) => {
    test.slow()
    await appReady(page)
    const item = await captureText(page, LINES.join('\n'))

    await openItem(page, item.id)
    await createFolderInPicker(page, FOLDER)
    await expect(fileButton(page)).toContainText(`File to ${FOLDER}`)
    await fileButton(page).click()

    await expectToast(page, `Filed to ${FOLDER}`)
    await expect(page.locator(`[data-item-id="${item.id}"]`)).toHaveCount(0)

    await expect.poll(async () => (await getItem(page, item.id))?.filedAt ?? null).not.toBeNull()
    const filed = (await getItem(page, item.id)) as InboxItem
    expect(filed.filedAction).toBe('folder')
    expect(filed.filedTo).toMatch(new RegExp(`^${FOLDER}/[^/]+\\.md$`))
    const notePath = filed.filedTo as string

    const folderDir = join(testVaultPath, FOLDER)
    expect(markdownIn(folderDir)).toHaveLength(1)
    const body = readFileSync(join(testVaultPath, notePath), 'utf8')
    for (const line of LINES) expect(body).toContain(line)

    await expect
      .poll(async () => (await listedNotes(page)).filter((note) => note.path === notePath).length)
      .toBe(1)
    const history = await invoke<{ entries: FilingHistoryEntry[] }>(
      page,
      'inbox_get_filing_history',
      { input: { limit: 20 } }
    )
    expect(history.entries.find((entry) => entry.itemId === item.id)).toMatchObject({
      filedTo: notePath,
      filedAction: 'folder'
    })
    expect(await listedInboxIds(page)).not.toContain(item.id)

    await restart(app)
    await appReady(page)

    expect((await getItem(page, item.id))?.filedTo).toBe(notePath)
    expect(await listedInboxIds(page)).not.toContain(item.id)
    expect(markdownIn(folderDir)).toHaveLength(1)
    await expect
      .poll(
        async () =>
          (await listedNotes(page)).filter((note) => note.path.startsWith(`${FOLDER}/`)).length
      )
      .toBe(1)
    await navigateTo(page, 'inbox')
    await expect(page.locator(`[data-item-id="${item.id}"]`)).toHaveCount(0)
  })

  test('filed to the vault root, the toast names Notes', async ({ page, testVaultPath }) => {
    await appReady(page)
    const item = await captureText(page, 'Root filing check\nsecond line stays')

    await openItem(page, item.id)
    await pickRoot(page)
    await fileButton(page).click()

    await expectToast(page, 'Filed to Notes')
    await expect(page.locator(`[data-item-id="${item.id}"]`)).toHaveCount(0)
    await expect.poll(async () => (await getItem(page, item.id))?.filedAt ?? null).not.toBeNull()
    const notePath = (await getItem(page, item.id))?.filedTo ?? ''
    // The test vault names no default note folder, so the root is the vault's own.
    expect(notePath).toMatch(/^[^/]+\.md$/)
    const body = readFileSync(join(testVaultPath, notePath), 'utf8')
    expect(body).toContain('Root filing check')
    expect(body).toContain('second line stays')
  })
})

test.describe('a file capture filed', () => {
  test('into a folder, the image is copied there under its filed name and no note is made', async ({
    page,
    testVaultPath
  }) => {
    await appReady(page)
    const item = await captureImage(page, 'harbor-sketch.png')
    expect(item.type).toBe('image')
    const inboxDir = join(testVaultPath, 'attachments', 'inbox', item.id)
    expect(existsSync(inboxDir)).toBe(true)
    const notesBefore = (await listedNotes(page)).filter(
      (note) => (note.fileType ?? 'markdown') === 'markdown'
    ).length

    await openImageItem(page, item.id)
    await expect(page.locator(`${PANEL} [data-testid="image-filing-mode"]`)).toBeVisible()
    await page.locator(`${PANEL} [data-testid="image-filing-mode-link"]`).click()
    await createFolderInPicker(page, 'Harbor Sketches')
    await fileButton(page).click()

    await expectToast(page, 'Filed to Harbor Sketches')
    await expect(page.locator(`[data-item-id="${item.id}"]`)).toHaveCount(0)
    await expect.poll(async () => (await getItem(page, item.id))?.filedAt ?? null).not.toBeNull()
    expect(await getItem(page, item.id)).toMatchObject({
      filedTo: 'Harbor Sketches/harbor-sketch.png',
      filedAction: 'folder'
    })

    const folderDir = join(testVaultPath, 'Harbor Sketches')
    expect(visibleFilesIn(folderDir)).toEqual(['harbor-sketch.png'])
    expect(
      Buffer.compare(readFileSync(join(folderDir, 'harbor-sketch.png')), Buffer.from(PNG_BYTES))
    ).toBe(0)
    expect(existsSync(inboxDir)).toBe(false)
    expect(
      (await listedNotes(page)).filter((note) => (note.fileType ?? 'markdown') === 'markdown')
        .length
    ).toBe(notesBefore)
  })

  test('linked to a note as "File in the sidebar", the note lists it under Inbox Captures', async ({
    page,
    testVaultPath
  }) => {
    await appReady(page)
    const note = await createNote(page, {
      title: 'Harbor Log',
      content: 'Tide notes',
      folder: 'notes'
    })
    const item = await captureImage(page, 'harbor-buoy.png')

    await openImageItem(page, item.id)
    await page.locator(`${PANEL} [data-testid="image-filing-mode-link"]`).click()
    await expect(page.locator(`${PANEL} [data-testid="image-filing-mode-link"]`)).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await pickRoot(page)
    await linkNote(page, 'Harbor Log')
    await fileButton(page).click()

    await expectToast(page, 'Linked to note')
    await expect(page.locator(`[data-item-id="${item.id}"]`)).toHaveCount(0)
    await expect
      .poll(async () => (await getItem(page, item.id))?.filedAction ?? null)
      .toBe('linked')

    // The root sends no folder, so the copy goes to the note's own folder.
    expect((await getItem(page, item.id))?.filedTo).toBe('notes/harbor-buoy.png')
    expect(existsSync(join(testVaultPath, 'notes', 'harbor-buoy.png'))).toBe(true)
    expect(firstInboxCapture(join(testVaultPath, note.path))).toMatch(
      /^- \[\[harbor-buoy\]\] \*\(\d{4}-\d{2}-\d{2}\)\*$/
    )
    expect(readFileSync(join(testVaultPath, note.path), 'utf8')).not.toContain('![')
  })

  test('linked to a note as "Embedded in the note", it is embedded and "Don\'t ask again" skips the choice next time', async ({
    page,
    testVaultPath
  }) => {
    await appReady(page)
    const note = await createNote(page, { title: 'Chart Room', content: 'Charts', folder: 'notes' })
    const item = await captureImage(page, 'harbor-chart.png')

    await openImageItem(page, item.id)
    const embed = page.locator(`${PANEL} [data-testid="image-filing-mode-embed"]`)
    await embed.click()
    await expect(embed).toHaveAttribute('aria-pressed', 'true')
    // Embedding stores the image under the note: there is no folder to pick.
    await expect(folderPicker(page)).toHaveCount(0)
    await page.locator(`${PANEL} [data-testid="image-filing-mode-remember"]`).check()
    await linkNote(page, 'Chart Room')
    await fileButton(page).click()

    await expectToast(page, 'Linked to note')
    await expect(page.locator(`[data-item-id="${item.id}"]`)).toHaveCount(0)
    await expect
      .poll(async () => (await getItem(page, item.id))?.filedAction ?? null)
      .toBe('linked')
    expect((await getItem(page, item.id))?.filedTo).toMatch(/^attachments\/[^/]+\/[^/]+\.png$/)

    expect(firstInboxCapture(join(testVaultPath, note.path))).toMatch(
      /^!\[[^\]]*\]\([^)]*attachments\/[^)]+\.png\)$/
    )
    expect(readFileSync(join(testVaultPath, note.path), 'utf8')).not.toContain('[[harbor-chart]]')
    expect(existsSync(join(testVaultPath, 'notes', 'harbor-chart.png'))).toBe(false)

    const next = await captureImage(page, 'harbor-flag.png')
    await openItem(page, next.id)
    await expect(page.locator(`${PANEL} [data-testid="image-filing-mode"]`)).toHaveCount(0)
    // The remembered mode still applies: an embed, so no folder row.
    await expect(folderPicker(page)).toHaveCount(0)
    await expect(fileButton(page)).toBeDisabled()
  })
})

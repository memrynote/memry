// Archive, restore, delete and edit an inbox item through the inbox UI, read back over the inbox
// commands and across a restart. Electron's `tests/e2e/inbox.e2e.ts:380-440` ("Inbox Item
// Management") names these cases but asserts nothing (`expect(true).toBe(true)`); the behaviour
// comes from the Electron components the Tauri ones are copied from:
// `components/inbox/inbox-archived-view.tsx:126-163` (restore and delete permanently, no confirm),
// `components/inbox/inbox-list.tsx:465,573-590,693-706` (the row's Rename, not offered for notes
// and reminders), `hooks/use-undoable-action.ts:43-59` (the archive toast's Undo and its
// `"<title>" restored` toast), `components/inbox-detail/inbox-detail-panel.tsx:519-544` (the note
// editor, and the title field of voice, image and pdf items) and `hooks/use-inbox-keyboard.ts:39`
// (`r` refreshes the list).
import { navigateTo } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { typeInEditor } from '../../harness/editor'
import { PNG_BYTES } from '../../harness/attachments'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

/** The fields of `inbox_get`'s `InboxItemView` this spec reads. */
interface InboxItem {
  id: string
  type: string
  title: string
  content: string | null
}

interface CaptureResponse {
  success: boolean
  item: InboxItem | null
  error?: string | null
}

interface ListResponse {
  items: { id: string; title: string }[]
}

/** A text capture, which the inbox keeps as a `note`, as the capture bar makes one. */
async function captureText(page: Page, content: string): Promise<InboxItem> {
  const response = await invoke<CaptureResponse>(page, 'inbox_capture_text', {
    input: { content }
  })
  expect(response.error ?? null).toBeNull()
  expect(response.item?.type).toBe('note')
  return response.item!
}

/** An image capture, whose title is the file name without its extension. */
async function captureImage(page: Page, filename: string): Promise<InboxItem> {
  const response = await page.evaluate(
    ([base64, name]: [string, string]) => {
      const binary = atob(base64)
      const body = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) body[i] = binary.charCodeAt(i)
      return window.__TAURI__.core.invoke('inbox_capture_image', body, {
        headers: { 'x-memry-meta': JSON.stringify({ filename: name, mimeType: 'image/png' }) }
      }) as Promise<CaptureResponse>
    },
    [Buffer.from(PNG_BYTES).toString('base64'), filename] as [string, string]
  )
  expect(response.error ?? null).toBeNull()
  expect(response.item?.type).toBe('image')
  return response.item!
}

const getItem = (page: Page, id: string) => invoke<InboxItem | null>(page, 'inbox_get', { id })

const liveIds = async (page: Page): Promise<string[]> =>
  (await invoke<ListResponse>(page, 'inbox_list', { input: { limit: 200 } })).items.map(
    (item) => item.id
  )

const archivedIds = async (page: Page): Promise<string[]> =>
  (await invoke<ListResponse>(page, 'inbox_list_archived', { input: { limit: 200 } })).items.map(
    (item) => item.id
  )

/** The item's row, in the inbox list or the Archived list, whichever is showing. */
const row = (page: Page, id: string) => page.locator(`[data-item-id="${id}"]`)

const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text })

const viewTabs = (page: Page) => page.locator('[role="tablist"][aria-label="Inbox view selection"]')

/** The inbox page, on its Inbox or Archived view. */
async function openInbox(page: Page, view: 'Inbox' | 'Archived' = 'Inbox'): Promise<void> {
  await appReady(page)
  await navigateTo(page, 'inbox')
  const tab = viewTabs(page).getByRole('tab', { name: view, exact: true })
  await tab.click({ timeout: 20_000 })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

async function restartInto(app: TauriApp, page: Page, view: 'Inbox' | 'Archived'): Promise<void> {
  await restart(app)
  await openInbox(page, view)
}

/** Archives the item from its row's quick action, as a pointer does. */
async function archiveFromRow(page: Page, item: InboxItem): Promise<void> {
  await row(page, item.id).hover()
  await row(page, item.id).getByRole('button', { name: 'Archive item' }).click()
  await expect(row(page, item.id)).toHaveCount(0)
  await expect.poll(() => archivedIds(page)).toContain(item.id)
  expect(await liveIds(page)).not.toContain(item.id)
}

/**
 * Puts the caret at the end of the editor text `text` inside `editor`. The WebDriver plugin's click
 * and End are synthetic events, so neither moves the caret, which stays at the start. ProseMirror
 * takes the DOM selection set here through `selectionchange`.
 */
async function caretAtEndOf(editor: Locator, text: string): Promise<void> {
  await editor.evaluate((section: HTMLElement, blockText: string) => {
    const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent !== blockText) continue
      node.parentElement?.closest<HTMLElement>('[contenteditable="true"]')?.focus()
      window.getSelection()?.collapse(node, blockText.length)
      return
    }
    throw new Error(`no editor text reads "${blockText}"`)
  }, text)
}

/** Opens the row's context menu and starts the inline rename. */
async function startRename(page: Page, id: string) {
  await row(page, id).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const input = page.locator('input[aria-label="Rename item"]')
  await expect(input).toBeVisible()
  return input
}

test('an archived row is listed and found under Archived, and Restore puts it back for good', async ({
  app,
  page
}) => {
  await appReady(page)
  const kept = await captureText(page, 'Quokka habitat survey')
  const other = await captureText(page, 'Wombat burrow sketch')
  await openInbox(page)
  await expect(row(page, kept.id)).toContainText('Quokka habitat survey')

  await archiveFromRow(page, kept)
  await expect(toast(page, 'Archived "Quokka habitat survey"')).toBeVisible()
  await archiveFromRow(page, other)

  await viewTabs(page).getByRole('tab', { name: 'Archived', exact: true }).click()
  await expect(row(page, kept.id)).toContainText('Quokka habitat survey')
  await expect(row(page, other.id)).toBeVisible()

  // The search finds the item by its title and drops the one that does not match.
  await page.locator('[title="Search archived items"]').click()
  await page.locator('input[aria-label="Search archived items"]').fill('quokka')
  await expect(row(page, other.id)).toHaveCount(0)
  await expect(row(page, kept.id)).toBeVisible()

  await row(page, kept.id).getByRole('button', { name: 'Restore to inbox' }).click()
  await expect(row(page, kept.id)).toHaveCount(0)
  await expect.poll(() => archivedIds(page)).not.toContain(kept.id)
  expect(await liveIds(page)).toContain(kept.id)

  await viewTabs(page).getByRole('tab', { name: 'Inbox', exact: true }).click()
  await expect(row(page, kept.id)).toContainText('Quokka habitat survey')

  await restartInto(app, page, 'Inbox')
  await expect(row(page, kept.id)).toContainText('Quokka habitat survey')
  const archived = await archivedIds(page)
  expect(archived).toContain(other.id)
  expect(archived).not.toContain(kept.id)
})

test('the archive toast Undo restores the row with a "restored" toast', async ({ page }) => {
  await appReady(page)
  const item = await captureText(page, 'Numbat feeding times')
  await openInbox(page)

  await archiveFromRow(page, item)
  await toast(page, 'Archived "Numbat feeding times"').getByRole('button', { name: 'Undo' }).click()

  await expect(toast(page, '"Numbat feeding times" restored')).toBeVisible()
  await expect(row(page, item.id)).toContainText('Numbat feeding times')
  expect(await archivedIds(page)).not.toContain(item.id)
  expect(await liveIds(page)).toContain(item.id)
})

test('Delete permanently removes an archived item, and a restart does not bring it back', async ({
  app,
  page
}) => {
  await appReady(page)
  const item = await captureText(page, 'Bilby sighting log')
  await openInbox(page)
  await archiveFromRow(page, item)

  await viewTabs(page).getByRole('tab', { name: 'Archived', exact: true }).click()
  // Electron deletes from the row at once, with no confirm (inbox-archived-view.tsx:146-163).
  await row(page, item.id).getByRole('button', { name: 'Delete permanently' }).click()
  await expect(row(page, item.id)).toHaveCount(0)
  await expect(page.getByText('No archived items')).toBeVisible()
  await expect.poll(() => archivedIds(page)).not.toContain(item.id)
  expect(await getItem(page, item.id)).toBeNull()

  await restartInto(app, page, 'Archived')
  await expect(page.getByText('No archived items')).toBeVisible()
  expect(await archivedIds(page)).not.toContain(item.id)
  expect(await liveIds(page)).not.toContain(item.id)
  expect(await getItem(page, item.id)).toBeNull()
})

test('Rename from the row menu retitles the item, and Escape on a second rename keeps it', async ({
  app,
  page
}) => {
  await appReady(page)
  const item = await captureImage(page, 'whiteboard.png')
  expect(item.title).toBe('whiteboard')
  await openInbox(page)
  await expect(row(page, item.id)).toContainText('whiteboard')

  const input = await startRename(page, item.id)
  await input.fill('Sprint board photo')
  await input.press('Enter')
  await expect(input).toHaveCount(0)
  await expect(row(page, item.id)).toContainText('Sprint board photo')
  await expect.poll(async () => (await getItem(page, item.id))?.title).toBe('Sprint board photo')

  const second = await startRename(page, item.id)
  await second.fill('Thrown away title')
  await second.press('Escape')
  await expect(second).toHaveCount(0)
  await expect(row(page, item.id)).toContainText('Sprint board photo')
  expect((await getItem(page, item.id))?.title).toBe('Sprint board photo')

  await restartInto(app, page, 'Inbox')
  await expect(row(page, item.id)).toContainText('Sprint board photo')
  expect((await getItem(page, item.id))?.title).toBe('Sprint board photo')
})

test('the detail title field retitles an image item, across a restart', async ({ app, page }) => {
  await appReady(page)
  const item = await captureImage(page, 'receipt-scan.png')
  await openInbox(page)

  await row(page, item.id).click()
  const title = page.locator(
    'aside[aria-label="Item details"] input[placeholder="Name this item..."]'
  )
  await expect(title).toHaveValue('receipt-scan')
  await title.fill('Hardware store receipt')
  await title.press('Enter')

  await expect
    .poll(async () => (await getItem(page, item.id))?.title)
    .toBe('Hardware store receipt')
  await expect(row(page, item.id)).toContainText('Hardware store receipt')

  await restartInto(app, page, 'Inbox')
  expect((await getItem(page, item.id))?.title).toBe('Hardware store receipt')
  // The detail panel open before the restart comes back open (the tab's view state); a click on
  // its row now would close it.
  await expect(
    page.locator('aside[aria-label="Item details"] input[placeholder="Name this item..."]')
  ).toHaveValue('Hardware store receipt')
})

test("a text capture's editor saves its content, and its first line becomes the title", async ({
  app,
  page
}) => {
  await appReady(page)
  const item = await captureText(page, 'Platypus notes')
  await openInbox(page)

  await row(page, item.id).click()
  const editor = page.locator(
    'aside[aria-label="Item details"] section[aria-label="Content editor"]'
  )
  await editor.getByText('Platypus notes').click()
  await caretAtEndOf(editor, 'Platypus notes')
  await typeInEditor(page, ' revised')
  await page.keyboard.press('Enter')
  await typeInEditor(page, 'Spotted near the creek')

  // The editor saves 1.5 s after the last change (inbox-detail-panel.tsx:402-423).
  await expect
    .poll(async () => getItem(page, item.id), { timeout: 15_000 })
    .toMatchObject({ title: 'Platypus notes revised' })
  const saved = await getItem(page, item.id)
  expect(saved?.content).toContain('Platypus notes revised')
  expect(saved?.content).toContain('Spotted near the creek')
  await expect(row(page, item.id)).toContainText('Platypus notes revised')

  await restartInto(app, page, 'Inbox')
  const reread = await getItem(page, item.id)
  expect(reread?.title).toBe('Platypus notes revised')
  expect(reread?.content).toContain('Spotted near the creek')
  // The detail panel open before the restart comes back open with it.
  await expect(
    page.locator('aside[aria-label="Item details"] section[aria-label="Content editor"]')
  ).toContainText('Spotted near the creek')
})

test('`r` on a focused row refreshes the inbox and starts no rename', async ({ page }) => {
  await appReady(page)
  const item = await captureImage(page, 'parking-spot.png')
  await openInbox(page)
  await expect(row(page, item.id)).toBeVisible()

  // The list's keys act only while no field has the focus (use-inbox-keyboard.ts:37).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('j')
  await expect(row(page, item.id)).toHaveAttribute('tabindex', '0')

  await page.keyboard.press('r')
  await expect(toast(page, 'Inbox refreshed')).toBeVisible()
  await expect(page.locator('input[aria-label="Rename item"]')).toHaveCount(0)
  expect((await getItem(page, item.id))?.title).toBe('parking-spot')
})

// Text capture through the Inbox capture bar (Electron `tests/e2e/inbox.e2e.ts` T545 and the
// "concurrent operations" case of `integration.e2e.ts`, which only typed and asserted
// `expect(true)`). Here a typed capture lands as one `note` item that the list shows as just
// captured; Shift+Enter keeps every line and the first one becomes the title
// (`capture-input.tsx` handleSubmit); whitespace captures nothing; a repeat shows the duplicate
// notice until "Capture Anyway"; and twenty concurrent `inbox_capture_text` calls next to a typed
// capture each land once.
import { navigateTo } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

/** The fields of `inbox_list`'s `InboxListItemView` this spec reads. */
interface InboxRow {
  id: string
  type: string
  title: string
  content: string | null
}

interface InboxPage {
  items: InboxRow[]
  total: number
  hasMore: boolean
}

interface CaptureResult {
  success: boolean
  item: { id: string } | null
  error?: string | null
  duplicate?: boolean | null
}

type BatchWindow = Window & {
  __inboxCaptureBatch?: { done: boolean; results: CaptureResult[]; error: string | null }
}

const uniqueSuffix = (): string => Math.random().toString(36).slice(2, 8)

/** Every live capture, page by page (`inbox_list` answers at most 200 per call). */
async function listInbox(page: Page): Promise<InboxRow[]> {
  const rows: InboxRow[] = []
  for (;;) {
    const result = await invoke<InboxPage>(page, 'inbox_list', {
      input: { limit: 200, offset: rows.length }
    })
    rows.push(...result.items)
    if (!result.hasMore || result.items.length === 0) return rows
  }
}

const inboxTotal = async (page: Page): Promise<number> =>
  (await invoke<InboxPage>(page, 'inbox_list', { input: { limit: 1 } })).total

const withContent = async (page: Page, content: string): Promise<InboxRow[]> =>
  (await listInbox(page)).filter((row) => row.content === content)

/** The Inbox view of a ready app, with its capture bar. */
async function openInbox(page: Page): Promise<Locator> {
  await appReady(page)
  await navigateTo(page, 'inbox')
  const input = page.locator('textarea[aria-label="Capture input"]')
  await input.waitFor({ state: 'visible' })
  return input
}

/**
 * Shift+Enter in the capture field. tauri-plugin-wdio-webdriver drops held modifiers on named
 * keys (see `shiftTab` in `editor/editor-multi-block-indent.e2e.ts`), so `press('Shift+Enter')`
 * reaches the page as a bare Enter, which submits. The keydown goes out with `shiftKey` set
 * instead. A synthetic keydown has no default action, so once the capture bar's handler has let
 * it through (no `preventDefault`, no submit) the line break the browser would type is inserted.
 */
async function shiftEnter(input: Locator): Promise<void> {
  const passedThrough = await input.evaluate((field: HTMLTextAreaElement) => {
    field.focus()
    const init = { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true }
    const passed = field.dispatchEvent(
      new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
    )
    if (passed) document.execCommand('insertText', false, '\n')
    field.dispatchEvent(new KeyboardEvent('keyup', { ...init, bubbles: true, cancelable: true }))
    return passed
  })
  expect(passedThrough).toBe(true)
}

/** The list row of a `note` capture titled `title` (`inbox-list.tsx` `list.itemAria`). */
const noteRow = (page: Page, title: string): Locator =>
  page.getByRole('listitem', { name: `Note: ${title}`, exact: true })

test('a typed capture lands as one note item shown as just captured', async ({ page }) => {
  const input = await openInbox(page)
  const before = await inboxTotal(page)
  const text = `Typed inbox capture ${uniqueSuffix()}`

  await input.fill(text)
  await input.press('Enter')

  const row = noteRow(page, text)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row.getByText('now', { exact: true })).toBeVisible()
  await expect(input).toHaveValue('')
  await expect.poll(() => inboxTotal(page)).toBe(before + 1)
  const stored = await withContent(page, text)
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({ type: 'note', title: text, content: text })
})

test('Shift+Enter keeps every line and the first line titles the capture', async ({ page }) => {
  const input = await openInbox(page)
  const suffix = uniqueSuffix()
  const lines = [`First line ${suffix}`, 'Second line', 'Third line']

  await input.fill(lines[0])
  await shiftEnter(input)
  await input.type(lines[1])
  await shiftEnter(input)
  await input.type(lines[2])
  await expect(input).toHaveValue(lines.join('\n'))
  await input.press('Enter')

  // handleSubmit marks a title cut from longer text with "...".
  const title = `${lines[0]}...`
  await expect(noteRow(page, title)).toBeVisible({ timeout: 15_000 })
  const stored = await withContent(page, lines.join('\n'))
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({ type: 'note', title })
})

test('Enter on whitespace captures nothing', async ({ page }) => {
  const input = await openInbox(page)
  const before = await inboxTotal(page)

  await input.fill('   \n  ')
  await input.press('Enter')
  // The whitespace submit is refused before any call, so once the capture typed after it is
  // listed, it is the only new item.
  const text = `After whitespace capture ${uniqueSuffix()}`
  await input.fill(text)
  await input.press('Enter')

  await expect(noteRow(page, text)).toBeVisible({ timeout: 15_000 })
  expect(await inboxTotal(page)).toBe(before + 1)
})

test('a repeat capture shows the duplicate notice until Capture Anyway', async ({ page }) => {
  const input = await openInbox(page)
  // The duplicate check skips content under 20 characters (`duplicate_by_content`), and the
  // notice cuts titles past 50.
  const text = `Duplicate capture check ${uniqueSuffix()}`

  await input.fill(text)
  await input.press('Enter')
  await expect(noteRow(page, text)).toBeVisible({ timeout: 15_000 })
  await expect(input).toHaveValue('')
  const afterFirst = await inboxTotal(page)

  await input.fill(text)
  await input.press('Enter')
  await expect(page.getByText(`Already captured: “${text}”`, { exact: true })).toBeVisible()
  await expect(input).toHaveValue(text)
  expect(await inboxTotal(page)).toBe(afterFirst)
  expect(await withContent(page, text)).toHaveLength(1)

  await page.getByRole('button', { name: 'Capture Anyway', exact: true }).click()
  await expect.poll(() => inboxTotal(page)).toBe(afterFirst + 1)
  await expect(input).toHaveValue('')
  await expect(page.getByText(`Already captured: “${text}”`, { exact: true })).toBeHidden()
  await expect(noteRow(page, text)).toHaveCount(2)
  const stored = await withContent(page, text)
  expect(stored).toHaveLength(2)
  expect(new Set(stored.map((row) => row.id)).size).toBe(2)
})

test('twenty concurrent captures and a typed one each land once', async ({ page }) => {
  const input = await openInbox(page)
  const before = await inboxTotal(page)
  const suffix = uniqueSuffix()
  const batch = Array.from({ length: 20 }, (_, i) => `Concurrent capture ${suffix} number ${i}`)
  const typed = `Concurrent typed capture ${suffix}`

  // The field is filled first so its Enter goes out while the batch is still in flight; the batch
  // runs in the page and parks its answers on `window`, because the driver serializes commands.
  await input.fill(typed)
  await page.evaluate((contents: string[]) => {
    const target = window as BatchWindow
    target.__inboxCaptureBatch = { done: false, results: [], error: null }
    void Promise.all(
      contents.map((content) =>
        window.__TAURI__.core.invoke('inbox_capture_text', {
          input: { content, title: content, source: 'api' }
        })
      )
    ).then(
      (results) => {
        target.__inboxCaptureBatch = {
          done: true,
          results: results as CaptureResult[],
          error: null
        }
      },
      (error: unknown) => {
        target.__inboxCaptureBatch = { done: true, results: [], error: String(error) }
      }
    )
  }, batch)
  await input.press('Enter')

  await expect
    .poll(() => page.evaluate(() => (window as BatchWindow).__inboxCaptureBatch?.done ?? false), {
      timeout: 30_000
    })
    .toBe(true)
  const outcome = await page.evaluate(() => (window as BatchWindow).__inboxCaptureBatch)
  expect(outcome?.error).toBeNull()
  const results = outcome?.results ?? []
  expect(results).toHaveLength(20)
  expect(results.filter((result) => result.success && result.item !== null)).toHaveLength(20)
  const batchIds = results.map((result) => result.item?.id)
  expect(new Set(batchIds).size).toBe(20)

  await expect(noteRow(page, typed)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => inboxTotal(page), { timeout: 15_000 }).toBe(before + 21)
  const rows = await listInbox(page)
  for (const content of [...batch, typed]) {
    expect(rows.filter((row) => row.content === content)).toHaveLength(1)
  }
  const landed = rows.filter((row) => [...batch, typed].includes(row.content ?? ''))
  expect(new Set(landed.map((row) => row.id)).size).toBe(21)
  expect(landed.every((row) => row.type === 'note')).toBe(true)
})

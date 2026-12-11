// Port of apps/desktop/tests/e2e/readwise-takeover.e2e.ts (#1417). Electron stubbed `fetch` in
// each main process. Here one local fake Readwise server stands in for readwise.io, reached
// through `MEMRY_TEST_READWISE_ORIGIN` (HOOKS.md). The harness hands both instances one
// `extraEnv`, so the server keeps each device's library and request log by the token it is sent
// (`TOKEN_A`, `TOKEN_B`), as the two Electron stubs did per process. A's first import goes
// through the Import dialog (#7460); Electron's later `import.start({ importerId: 'readwise' })`
// calls are `import_readwise_sync_now` here.
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as path from 'node:path'

import { expect, test } from '../../fixtures/sync-auth-fixtures'
import {
  syncBothAndWait,
  triggerSync,
  waitForCrdtQueueIdle,
  waitForSyncIdle,
  waitForSyncOnline
} from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'

const SYNC_TIMEOUT = 90_000
const TOKEN_A = 'rw-e2e-token-a'
const TOKEN_B = 'rw-e2e-token-b'

interface StubHighlight {
  id: number
  text: string
  location: number
  created_at: string
  updated_at: string
}

function stubBook(id: number, title: string, highlights: StubHighlight[]) {
  return {
    user_book_id: id,
    is_deleted: false,
    title,
    readable_title: title,
    author: 'Test Author',
    category: 'books',
    source: 'kindle',
    source_url: null,
    readwise_url: `https://readwise.io/bookreview/${id}`,
    cover_image_url: null,
    book_tags: [],
    document_note: '',
    summary: '',
    highlights: highlights.map((h) => ({
      is_deleted: false,
      is_discard: false,
      note: '',
      tags: [],
      location_type: 'location',
      highlighted_at: h.created_at,
      readwise_url: `https://readwise.io/open/${h.id}`,
      ...h
    }))
  }
}

type StubBook = ReturnType<typeof stubBook>

const hl = (id: number, day: number): StubHighlight => ({
  id,
  text: `Highlight ${id}`,
  location: id,
  created_at: `2026-10-0${day}T10:00:00Z`,
  updated_at: `2026-10-0${day}T10:00:00Z`
})

function library(extra = false): StubBook[] {
  return [
    stubBook(1, 'Deep Work', [hl(11, 1), hl(12, 2), ...(extra ? [hl(13, 5)] : [])]),
    stubBook(2, 'Atomic Habits', [hl(21, 1)]),
    stubBook(3, 'Walden', [hl(31, 1)])
  ]
}

/** Each device's Readwise, by the token it sends. */
const accounts = new Map<string, { books: StubBook[]; requests: string[] }>()

/**
 * Every request, known token or not, as Electron's stub logged every readwise.io request in its
 * process. A device that dropped its token sends none, so a tokenless request shows up only here.
 */
const allRequests: { token: string | undefined; path: string }[] = []

/** Electron's stub as a server: `/api/v2/auth/` answers 204, every other path the export. */
const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://readwise.invalid')
  const token = /^Token (.+)$/.exec(request.headers.authorization ?? '')?.[1]
  allRequests.push({ token, path: url.pathname + url.search })
  const account = token === undefined ? undefined : accounts.get(token)
  if (!account) {
    response.writeHead(401).end()
    return
  }
  account.requests.push(url.pathname + url.search)
  if (url.pathname === '/api/v2/auth/') {
    response.writeHead(204).end()
    return
  }
  const ids = url.searchParams.get('ids')?.split(',').map(Number)
  const after = url.searchParams.get('updatedAfter')
  const results = account.books.flatMap((book) => {
    if (ids && !ids.includes(book.user_book_id)) return []
    let highlights = book.highlights
    if (after) {
      highlights = highlights.filter((h) => Date.parse(h.updated_at) > Date.parse(after))
      if (highlights.length === 0) return []
    }
    return [{ ...book, highlights }]
  })
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ nextPageCursor: null, results }))
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0

test.use({ extraEnv: { MEMRY_TEST_READWISE_ORIGIN: `http://127.0.0.1:${port}` } })

test.afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

/** The device with `token` reads `books` from now on, with an empty request log. */
function installReadwiseStub(token: string, books: StubBook[]): void {
  accounts.set(token, { books, requests: [] })
}

function readwiseRequests(token: string): string[] {
  return [...(accounts.get(token)?.requests ?? [])]
}

function noteFiles(vaultPath: string): string[] {
  const root = path.join(vaultPath, 'Readwise')
  if (!fs.existsSync(root)) return []
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.md'))
    .map((file) => path.join(root, file))
}

const bodies = (vaultPath: string): Record<string, string> =>
  Object.fromEntries(
    noteFiles(vaultPath).map((file) => [path.basename(file), fs.readFileSync(file, 'utf8')])
  )

interface ReadwiseStatus {
  connected: boolean
  thisDevicePulls: boolean
  pullingDeviceName: string | null
}

/**
 * The command's answer (`{ success: true }` for one that answers nothing), or Electron's
 * `{ success: false, error }` when it fails, as the renderer's `readwiseService` settles it.
 */
function settle<T>(
  page: Page,
  command: string,
  args: Record<string, unknown> = {}
): Promise<T | { success: false; error: string }> {
  return page.evaluate(
    ([name, params]: [string, Record<string, unknown>]) =>
      window.__TAURI__.core.invoke(name, params).then(
        (value) => value ?? { success: true },
        (error: unknown) => ({
          success: false,
          error: (error as { message?: string })?.message ?? String(error)
        })
      ),
    [command, args]
  ) as Promise<T | { success: false; error: string }>
}

const status = (page: Page) => settle<ReadwiseStatus>(page, 'import_readwise_status')

async function startImport(page: Page): Promise<void> {
  const res = await settle(page, 'import_readwise_sync_now')
  expect(res).toBeTruthy()
}

/** Settings › Import › Readwise, then the first-import preview's confirm (#7460). */
async function importFromDialog(page: Page, count: number): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await page.getByTestId('import-source-readwise').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: new RegExp(`^Import ${count} (books|notes)$`) }).click()
  await expect(dialog.getByText('Import complete')).toBeVisible({ timeout: SYNC_TIMEOUT })
  await expect(dialog.getByText(`${count} items imported`)).toBeVisible()
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // Leave Settings, as the rest of the test drives the app through IPC only.
  await page.keyboard.press('Escape')
}

async function syncBoth(pageA: Page, pageB: Page): Promise<void> {
  for (const page of [pageA, pageB]) {
    const result = await triggerSync(page)
    if (!result.success) throw new Error(result.error || 'Sync trigger failed')
  }
}

test.describe('Readwise: one pulling device (#1417)', () => {
  test('A pulls, B shows where Readwise syncs, B takes over, and no book is duplicated', async ({
    appB,
    page: pageA,
    pageB,
    testVaultPath: vaultPathA,
    vaultPathB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(360_000)
    await Promise.all([waitForSyncOnline(pageA), waitForSyncOnline(pageB)])
    installReadwiseStub(TOKEN_A, library())
    installReadwiseStub(TOKEN_B, library())
    // Both devices have pulled since launch, as in a running app.
    await syncBoth(pageA, pageB)

    // A connects: sync is on and nobody claims Readwise, so A claims it.
    const connected = await settle(pageA, 'import_readwise_connect', { token: TOKEN_A })
    expect(connected).toMatchObject({ connected: true, thisDevicePulls: true })

    await importFromDialog(pageA, 3)
    expect(noteFiles(vaultPathA)).toHaveLength(3)

    // Memry sync delivers A's notes and A's claim to B.
    await expect
      .poll(
        async () => {
          await syncBoth(pageA, pageB)
          const statusB = (await status(pageB)) as ReadwiseStatus
          return {
            notes: noteFiles(vaultPathB).length,
            // Electron's `expect.any(String)`: pw-compat has no asymmetric matchers.
            syncsOn: typeof statusB.pullingDeviceName
          }
        },
        { timeout: SYNC_TIMEOUT, intervals: [1_000, 3_000] }
      )
      .toMatchObject({ notes: 3, syncsOn: 'string' })
    expect(await status(pageB)).toMatchObject({ connected: false })

    // B refuses to connect beside A, and has no token to run with.
    const refused = await settle(pageB, 'import_readwise_connect', { token: TOKEN_B })
    expect(refused).toMatchObject({ success: false })

    // B takes over. The call returns once the claim is pushed.
    const before = bodies(vaultPathB)
    const taken = await settle(pageB, 'import_readwise_take_over', { token: TOKEN_B })
    expect(taken).toMatchObject({ connected: true, thisDevicePulls: true })

    // B's first run is a full export that adopts A's notes by readwise_url.
    await startImport(pageB)
    await expect
      .poll(() => readwiseRequests(TOKEN_B).length, { timeout: SYNC_TIMEOUT })
      .toBeGreaterThan(1)
    await waitForSyncIdle(pageB, SYNC_TIMEOUT)
    expect(noteFiles(vaultPathB)).toHaveLength(3)
    expect(bodies(vaultPathB)).toEqual(before)

    // A learns about the claim, stops, and drops its token.
    await expect
      .poll(
        async () => {
          await syncBoth(pageA, pageB)
          const statusA = (await status(pageA)) as ReadwiseStatus
          return { connected: statusA.connected, syncsOn: !statusA.thisDevicePulls }
        },
        { timeout: SYNC_TIMEOUT, intervals: [1_000, 3_000] }
      )
      .toEqual({ connected: false, syncsOn: true })
    // From here on only B, with its own token, may reach Readwise.
    const claimMoved = allRequests.length

    // A new highlight in Readwise is written by B, and reaches A through memry sync, once.
    installReadwiseStub(TOKEN_B, library(true))
    const withHighlight = (vaultPath: string) =>
      Object.values(bodies(vaultPath)).filter((body) => body.includes('Highlight 13'))
    // A note that just arrived through memry sync is skipped while it is held
    // open (D6) and goes on the retry list, so the run is repeated until the
    // note is released, as the scheduler's next tick does.
    await expect
      .poll(
        async () => {
          await startImport(pageB)
          return withHighlight(vaultPathB).length
        },
        { timeout: SYNC_TIMEOUT, intervals: [2_000, 5_000] }
      )
      .toBe(1)
    await waitForCrdtQueueIdle(appB)
    await expect
      .poll(
        async () => {
          await syncBothAndWait(pageA, pageB)
          return withHighlight(vaultPathA).length
        },
        { timeout: SYNC_TIMEOUT, intervals: [1_000, 3_000] }
      )
      .toBe(1)
    expect(noteFiles(vaultPathA)).toHaveLength(3)
    expect(noteFiles(vaultPathB)).toHaveLength(3)
    expect(withHighlight(vaultPathB)[0].match(/Highlight 13/g)).toHaveLength(1)
    expect(withHighlight(vaultPathA)[0].match(/Highlight 13/g)).toHaveLength(1)
    expect(allRequests.slice(claimMoved).filter((request) => request.token !== TOKEN_B)).toEqual([])
  })
})

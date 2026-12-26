// Canvas documents copied into or removed from `<vault>/canvases/` by another program (#3517).
//
// Electron: the vault watcher turns a removed canvas document into a canvas delete once its
// rename window is over (`main/vault/watcher.ts:1603` -> `main/canvas/delete.ts:59`
// `trackExternalCanvasRemoval`), and every vault open reconciles the documents on disk with the
// records (`main/vault/index.ts:748` `reconcileCanvasFiles`): a document no record knows is
// adopted, and a document removed while the app was closed is a delete. A copied-in document is
// adopted by that open-time reconcile, not by the watcher, in both apps, so the copy is checked
// after a relaunch.
//
// Tauri: `crates/memry-desktop/src/canvas/watch.rs` (`removed_outside`,
// `replay_missed_removals`) and `canvas/reconcile.rs` (`adopt_in`).
import { readdirSync, readFileSync } from 'node:fs'
import { copyFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { type TauriApp, restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface CanvasSummary {
  id: string
  title: string | null
}

interface CanvasView extends CanvasSummary {
  scene: string
}

const COPIED_TITLE = 'Copied in'
const COPIED_PATH = `canvases/${COPIED_TITLE}.excalidraw`
const COPIED_ELEMENT = 'copied-rect'
// A byte copy of the adopted document, sidecar and all: two files naming one canvas.
const SECOND_TITLE = 'Copied in again'
const SECOND_PATH = `canvases/${SECOND_TITLE}.excalidraw`

/** An `.excalidraw` file as Excalidraw itself saves one: no memry sidecar, one rectangle. */
const COPIED_DOCUMENT = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements: [
      {
        id: COPIED_ELEMENT,
        type: 'rectangle',
        x: 10,
        y: 20,
        width: 120,
        height: 80,
        angle: 0,
        strokeColor: '#1e1e1e',
        backgroundColor: 'transparent',
        fillStyle: 'solid',
        strokeWidth: 2,
        strokeStyle: 'solid',
        roughness: 1,
        opacity: 100,
        groupIds: [],
        frameId: null,
        roundness: null,
        seed: 1,
        version: 1,
        versionNonce: 1,
        isDeleted: false,
        boundElements: null,
        updated: 1,
        link: null,
        locked: false
      }
    ],
    appState: { viewBackgroundColor: '#ffffff' },
    files: {}
  },
  null,
  2
)

async function openVault(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

async function liveIds(page: Page): Promise<string[]> {
  const { canvases } = await invoke<{ canvases: CanvasSummary[] }>(page, 'canvas_list')
  return canvases.map((canvas) => canvas.id)
}

async function titled(page: Page, title: string): Promise<CanvasSummary[]> {
  const { canvases } = await invoke<{ canvases: CanvasSummary[] }>(page, 'canvas_list')
  return canvases.filter((canvas) => canvas.title === title)
}

/** The vault path of the document whose memry sidecar names canvas `id`, or null. */
function documentOf(vault: string, id: string): string | null {
  const entries = readdirSync(join(vault, 'canvases'), { recursive: true, encoding: 'utf8' })
  for (const entry of entries) {
    if (!entry.endsWith('.excalidraw')) continue
    const text = readFileSync(join(vault, 'canvases', entry), 'utf8')
    const meta = (JSON.parse(text) as { memry?: { id?: string } }).memry
    if (meta?.id === id) return `canvases/${entry.replaceAll('\\', '/')}`
  }
  return null
}

function row(page: Page, id: string) {
  return page.locator(`[data-testid="canvas-tree-row"][data-row-key="canvas:${id}"]`)
}

async function expandCanvasSection(page: Page): Promise<void> {
  const header = page.getByRole('button', { name: /Canvases section/ })
  await expect(header).toBeVisible({ timeout: 30_000 })
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}

/** Whether `data.db` still holds canvas `id` as a deleted row: a tombstone, not a vanished row. */
async function tombstoned(app: TauriApp, id: string): Promise<boolean> {
  const rows = await invokeTest<{ deleted: number }[]>(app, 'e2e_debug_query', {
    sql: `SELECT deleted_at IS NOT NULL AS deleted FROM canvases WHERE id = '${id}'`
  })
  return rows.length === 1 && rows[0].deleted === 1
}

// Three boots of the app, each with a background reconcile to wait out.
const TIMEOUT_MS = 300_000

test('canvas documents copied in or removed outside the app, live and across restarts', async ({
  app,
  page,
  testVaultPath
}) => {
  test.setTimeout(TIMEOUT_MS)
  await openVault(page)
  await invoke(page, 'settings_set_group', { group: 'features', patch: { spatialCanvas: true } })
  await page.reload()
  await openVault(page)
  await expandCanvasSection(page)

  // Two canvases this device made, so each has a document it knows.
  const create = (title: string) => invoke<CanvasView>(page, 'canvas_create', { input: { title } })
  const removedLive = await create('Removed while running')
  const removedClosed = await create('Removed while closed')
  await expect(row(page, removedLive.id)).toBeVisible({ timeout: 20_000 })
  await expect(row(page, removedClosed.id)).toBeVisible()
  await expect.poll(() => documentOf(testVaultPath, removedLive.id)).not.toBeNull()
  await expect.poll(() => documentOf(testVaultPath, removedClosed.id)).not.toBeNull()
  const livePath = documentOf(testVaultPath, removedLive.id)!
  const closedPath = documentOf(testVaultPath, removedClosed.id)!

  // ------------------------------------------------- removed while the app runs
  await rm(join(testVaultPath, livePath))
  await expect.poll(() => liveIds(page), { timeout: 30_000 }).not.toContain(removedLive.id)
  expect(await invoke<CanvasView | null>(page, 'canvas_get', { id: removedLive.id })).toBeNull()
  expect(await tombstoned(app, removedLive.id)).toBe(true)
  await expect(row(page, removedLive.id)).toHaveCount(0, { timeout: 20_000 })
  // The other canvas is untouched.
  expect(await liveIds(page)).toContain(removedClosed.id)

  // ------------------------------------------------- copied in while the app runs
  await invokeTest(app, 'e2e_vault_write_outside', {
    path: COPIED_PATH,
    text: COPIED_DOCUMENT,
    replace: false
  })

  // ------------------------------------------------- relaunch, one removed while closed
  await restart(app, () => rm(join(testVaultPath, closedPath)))
  await openVault(page)

  await expect
    .poll(async () => (await titled(page, COPIED_TITLE)).length, { timeout: 30_000 })
    .toBe(1)
  await expect.poll(() => liveIds(page), { timeout: 30_000 }).not.toContain(removedClosed.id)
  expect(await tombstoned(app, removedClosed.id)).toBe(true)
  expect(await liveIds(page)).not.toContain(removedLive.id)

  const [copied] = await titled(page, COPIED_TITLE)
  const view = await invoke<CanvasView | null>(page, 'canvas_get', { id: copied.id })
  const elements = (JSON.parse(view!.scene) as { elements: { id: string }[] }).elements
  expect(elements.map((element) => element.id)).toEqual([COPIED_ELEMENT])
  // The adopted file now names its canvas, so the next open finds it known.
  expect(documentOf(testVaultPath, copied.id)).toBe(COPIED_PATH)

  // The open-time reconcile announces no adoption (Electron's `reconcileCanvasFiles` neither), so
  // the tree reads the adopted canvas on its next fetch.
  await page.reload()
  await openVault(page)
  await expandCanvasSection(page)
  await expect(row(page, copied.id)).toBeVisible({ timeout: 20_000 })
  await expect(row(page, removedLive.id)).toHaveCount(0)
  await expect(row(page, removedClosed.id)).toHaveCount(0)

  // ------------------------------------------------- relaunch again: adopted once, gone stays gone
  // The second open's reconcile is what could adopt the first copy twice or bring a removed canvas
  // back. A copy of the adopted file, made while the app is closed, is adopted by that same pass
  // under a new id (the id in the file is taken), so its arrival proves the pass ran.
  await restart(app, () =>
    copyFile(join(testVaultPath, COPIED_PATH), join(testVaultPath, SECOND_PATH))
  )
  await openVault(page)
  await expect
    .poll(async () => (await titled(page, SECOND_TITLE)).length, { timeout: 30_000 })
    .toBe(1)
  const [second] = await titled(page, SECOND_TITLE)
  expect(second.id).not.toBe(copied.id)
  expect(documentOf(testVaultPath, second.id)).toBe(SECOND_PATH)
  expect((await titled(page, COPIED_TITLE)).map((canvas) => canvas.id)).toEqual([copied.id])
  expect(documentOf(testVaultPath, copied.id)).toBe(COPIED_PATH)
  const ids = await liveIds(page)
  expect(ids).not.toContain(removedLive.id)
  expect(ids).not.toContain(removedClosed.id)
  expect(await tombstoned(app, removedLive.id)).toBe(true)
  expect(await tombstoned(app, removedClosed.id)).toBe(true)
})

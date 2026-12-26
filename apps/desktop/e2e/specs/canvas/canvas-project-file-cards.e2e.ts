// Project and filed-file cards on the spatial canvas (#2082). Ported from Electron's
// `canvas-project-file-cards.e2e.ts` (#3517).
//
// Both are placed through the Add card picker the way a user places them, and both are asserted
// against the scene JSON the store holds: the card is a rectangle carrying only
// `{ entityType, entityId }`, never the project's or file's content. Rename, move and delete run
// through the `tasks_project_*` and `notes_*` commands so the card follows the entity.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { dismissFirstRunOnboarding, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { PNG_BYTES } from '../../harness/attachments'
import { invokeTest } from '../../harness/invoke-test'
import { newNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

// Electron's `test.describe.configure({ timeout: 240_000 })`.
const TIMEOUT_MS = 240_000

interface SceneElement {
  type: string
  isDeleted?: boolean
  customData?: { entityType?: string; entityId?: string }
}

/** Electron's `uniqueLabel` (`tests/e2e/utils/desktop-test-helpers.ts`). */
function uniqueLabel(label: string): string {
  return `E2E ${label} ${Date.now()}`
}

/**
 * Electron's `openVault`: the vault is open and the shell is up (Electron waited 90 s for the
 * sidebar), then its `ready()`.
 */
async function openVault(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
  // Wait for the tour anchor so dismissal cannot race the tour's effect.
  await page
    .locator('[data-tour="new-note"]')
    .waitFor({ state: 'attached', timeout: 10_000 })
    .catch(() => {})
  await dismissFirstRunOnboarding(page)
}

async function enableSpatialCanvas(page: Page): Promise<void> {
  await invoke(page, 'settings_set_group', { group: 'features', patch: { spatialCanvas: true } })
  await page.reload()
  await openVault(page)
}

async function createCanvasFromSidebar(page: Page): Promise<string> {
  const header = page.getByRole('button', { name: /Canvases section/ })
  await expect(header).toBeVisible()
  await header.hover()
  await page.getByRole('button', { name: 'New canvas', exact: true }).click()
  await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 20000 })
  await expect(page.locator('.excalidraw').first()).toBeVisible({ timeout: 20000 })
  const list = await invoke<{ canvases: { id: string }[] }>(page, 'canvas_list')
  return list.canvases[0].id
}

async function cardsIn(page: Page, canvasId: string) {
  const canvas = await invoke<{ scene: string } | null>(page, 'canvas_get', { id: canvasId })
  const scene = canvas?.scene ?? ''
  const parsed = scene ? (JSON.parse(scene) as { elements?: SceneElement[] }) : { elements: [] }
  return {
    scene,
    cards: (parsed.elements ?? [])
      .filter((e) => e.type === 'rectangle' && !e.isDeleted && e.customData?.entityId)
      .map((e) => e.customData)
  }
}

async function pick(page: Page, query: string, key: string): Promise<void> {
  await page.getByTestId('canvas-add-card').click()
  // Fill once and wait out the picker's 150ms debounce; refilling on every poll would reset the
  // query and race the debounce it waits on.
  await page.getByTestId('canvas-add-input').fill(query)
  await expect(page.getByTestId(`canvas-add-item-${key}`)).toBeVisible({ timeout: 15000 })
  await page.getByTestId(`canvas-add-item-${key}`).click()
}

/**
 * The image's `memry-file://local/` URL as the webview loads it: WebView2 serves a custom scheme
 * from `https://memry-file.localhost/local/` (`lib/memry-file-url.ts` `toWebviewUrl`), the other
 * webviews load the scheme itself. Electron asserted the scheme form.
 */
const FILE_URL =
  process.platform === 'win32'
    ? /^https:\/\/memry-file\.localhost\/local\//
    : /^memry-file:\/\/local\//

test.describe('Spatial canvas — project and file cards (#2082)', () => {
  test('a project card is found, placed, survives a restart, follows a rename, opens, and dangles on delete', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await enableSpatialCanvas(page)
    const canvasId = await createCanvasFromSidebar(page)

    const name = uniqueLabel('Canvas Project')
    const secret = `DESCRIPTION_${Date.now()}`
    const created = await invoke<{ project?: { id: string } | null }>(
      page,
      'tasks_project_create',
      { input: { name, description: secret } }
    )
    const projectId = created?.project?.id ?? ''
    expect(projectId).toBeTruthy()

    await pick(page, name, `project:${projectId}`)

    const card = page.locator(`[data-canvas-card-entity="project:${projectId}"]`)
    await expect(card).toContainText(name, { timeout: 20000 })
    await expect
      .poll(async () => (await cardsIn(page, canvasId)).cards, { timeout: 15000 })
      .toEqual([{ entityType: 'project', entityId: projectId }])
    expect((await cardsIn(page, canvasId)).scene).not.toContain(secret)

    await page.reload()
    await openVault(page)
    await expect(card).toContainText(name, { timeout: 20000 })

    const renamed = uniqueLabel('Renamed Project')
    await invoke(page, 'tasks_project_update', { input: { id: projectId, name: renamed } })
    await expect(card).toContainText(renamed, { timeout: 20000 })

    await card.getByRole('button', { name: 'Open in tab' }).click()
    await expect(page.getByRole('tab', { name: renamed })).toBeVisible({ timeout: 20000 })

    await invoke(page, 'tasks_project_delete', { id: projectId })
    await page
      .getByRole('tab', { name: /Canvas|Untitled canvas/ })
      .first()
      .click()
    await expect(card).toHaveAttribute('data-canvas-card-state', 'dangling', { timeout: 20000 })
    expect((await cardsIn(page, canvasId)).cards).toEqual([
      { entityType: 'project', entityId: projectId }
    ])
  })

  test('a filed image is found, previewed, follows rename and move, opens in the viewer, and dangles on delete', async ({
    app,
    page,
    testVaultPath
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await enableSpatialCanvas(page)
    const canvasId = await createCanvasFromSidebar(page)

    const importDir = mkdtempSync(join(tmpdir(), 'memry-e2e-canvas-file-'))
    const base = `canvasfile${Date.now()}`
    const source = join(importDir, `${base}.png`)
    writeFileSync(source, PNG_BYTES)

    try {
      // Electron imported the path directly. `notes_import_files` reads only a file the user
      // dropped or picked, so the file is picked first through the import dialog's queued answer.
      await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFile', paths: [source] })
      const picked = await invoke<{ filePaths: string[] }>(page, 'notes_show_import_dialog')
      expect(picked.filePaths).toEqual([source])
      const imported = await invoke<{ success: boolean }>(page, 'notes_import_files', {
        input: { sourcePaths: [source], targetFolder: '' }
      })
      expect(imported.success).toBe(true)

      // Electron polled `notes.list` for the image titled `base`; `newNote` polls `notes_list`
      // the same way and, when none matches, names every listed note.
      const { id: fileId } = await newNote(
        page,
        [],
        (n) => n.fileType === 'image' && n.title === base
      )

      // NoteIndex updates fts_notes asynchronously after its 500ms IDLE_DELAY pass; wait until
      // quick-search indexes the adopted image before opening the single-shot Add card picker.
      await expect
        .poll(
          async () => {
            const res = await invoke<{ results?: { id: string }[] }>(page, 'search_quick', {
              text: base,
              noteFileTypes: ['pdf', 'image', 'audio', 'video']
            })
            return (res?.results ?? []).some((r) => r.id === fileId)
          },
          { timeout: 15000 }
        )
        .toBe(true)

      await pick(page, base, `file:${fileId}`)

      const card = page.locator(`[data-canvas-card-entity="file:${fileId}"]`)
      await expect(card).toContainText(base, { timeout: 20000 })
      await expect(card.locator('img')).toHaveAttribute('src', FILE_URL)
      await expect
        .poll(async () => (await cardsIn(page, canvasId)).cards, { timeout: 15000 })
        .toEqual([{ entityType: 'file', entityId: fileId }])

      const renamed = `${base}renamed`
      await invoke(page, 'notes_rename', { id: fileId, newTitle: renamed })
      await expect(card).toContainText(renamed, { timeout: 20000 })

      await invoke(page, 'notes_create_folder', { path: 'Filed' })
      await invoke(page, 'notes_move', { id: fileId, newFolder: 'Filed' })
      await expect(card).toContainText('Filed', { timeout: 20000 })
      const movedPath = join(testVaultPath, 'Filed', `${renamed}.png`)
      expect(readFileSync(movedPath).equals(PNG_BYTES)).toBe(true)

      await card.getByRole('button', { name: 'Open in tab' }).click()
      await expect(page.getByRole('tab', { name: renamed })).toBeVisible({ timeout: 20000 })

      await expect(page.getByRole('img', { name: renamed })).toBeVisible()

      await invoke(page, 'notes_delete', { id: fileId, permanent: null })
      await page
        .getByRole('tab', { name: /Canvas|Untitled canvas/ })
        .first()
        .click()
      await expect(card).toHaveAttribute('data-canvas-card-state', 'dangling', { timeout: 20000 })
      expect((await cardsIn(page, canvasId)).cards).toEqual([
        { entityType: 'file', entityId: fileId }
      ])
    } finally {
      rmSync(importDir, { recursive: true, force: true })
    }
  })
})

// The canvas surfaces the `specs/canvas/*` specs drive (#3517), ported from the helpers each of
// Electron's `tests/e2e/canvas-*.e2e.ts` files declared for itself. Electron read canvases and
// folders through `window.api.canvas` and `window.api.canvasFolder`; here the same reads go to
// the `canvas_*` and `canvas_folder_*` commands those services call.
import { waitForAppReady } from './app-helpers'
import { appReady } from './app-ready'
import { expect } from './pw-compat/expect'
import type { Page } from './pw-compat/page'
import { invoke } from './vault-commands'

/** One Excalidraw element of a parsed scene, reduced to what the specs read. */
export interface SceneElement {
  type: string
  isDeleted?: boolean
  customData?: { entityId?: string; entityType?: string }
}

export interface Scene {
  elements?: SceneElement[]
}

export interface CanvasSummary {
  id: string
  title: string | null
  folder: string | null
}

/**
 * Electron's `openVault`: the vault is open and the shell is up, then the first-run tour is
 * dismissed (Electron's `ready()`), on a cold launch and after every reload.
 */
export async function openVault(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

/**
 * Persists the `spatialCanvas` feature flag, then reloads so every `useFeatureFlags` mount reads
 * the new value on its first fetch. This is how Electron's specs drive the flag
 * (`tests/e2e/canvas-surface.e2e.ts` `setSpatialCanvasFlag`): through the settings API, never by
 * changing the default.
 */
export async function setSpatialCanvasFlag(page: Page, enabled: boolean): Promise<void> {
  const result = await page.evaluate(
    async (value: boolean) => window.api.settings.setFeaturesSettings({ spatialCanvas: value }),
    enabled
  )
  if (!result?.success) throw new Error(result?.error ?? 'setFeaturesSettings failed')
  await page.reload()
  await openVault(page)
}

/** The CANVASES section header button, whatever its expanded state. */
export function sectionHeader(page: Page) {
  return page.getByRole('button', { name: /Canvases section/ })
}

/** Expands the CANVASES section if it is collapsed, and leaves it expanded. */
export async function expandCanvasSection(page: Page): Promise<void> {
  const header = sectionHeader(page)
  await expect(header).toBeVisible({ timeout: 30_000 })
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}

export function row(page: Page, key: string) {
  return page.locator(`[data-testid="canvas-tree-row"][data-row-key="${key}"]`)
}

/** Opens a row's "⋯" menu and clicks one item by its visible label; hands back the menu. */
export async function rowAction(page: Page, key: string, label: string | RegExp) {
  const target = row(page, key)
  await expect(target).toBeVisible()
  await target.hover()
  await target.locator('[data-testid="canvas-row-actions"]').click()
  const menu = page.locator('[data-testid="canvas-row-actions-menu"]')
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: label, exact: typeof label === 'string' }).click()
  return menu
}

/**
 * Types a name into the field a row turns into, and commits it with Enter.
 *
 * The wait before typing is what Electron's specs assert: the field opens from a menu that is
 * still animating out, and a focus restore landing on it blurs the field, which the tree treats
 * as a commit and closes. So the field has to still be there, and still hold focus, a beat AFTER
 * it appeared. The half second is the window the assertion covers, not a wait for state.
 */
export async function commitInlineName(
  page: Page,
  rowKey: string,
  label: 'Folder name' | 'Canvas name',
  value: string
): Promise<void> {
  const field = row(page, rowKey).getByLabel(label)
  await expect(field).toBeVisible()
  await page.waitForTimeout(500)
  await expect(field).toBeVisible()
  await expect(field).toBeFocused()
  await field.fill(value)
  await field.press('Enter')
  await expect(field).toHaveCount(0)
}

export async function listCanvases(page: Page): Promise<CanvasSummary[]> {
  return (await invoke<{ canvases: CanvasSummary[] }>(page, 'canvas_list')).canvases
}

export async function folderPaths(page: Page): Promise<string[]> {
  const result = await invoke<{ folders: { path: string }[] }>(page, 'canvas_folder_list')
  return result.folders.map((folder) => folder.path)
}

/** The raw scene JSON of a canvas, or null when the canvas is missing. */
export async function canvasSceneJson(page: Page, id: string): Promise<string | null> {
  const canvas = await invoke<{ scene: string } | null>(page, 'canvas_get', { id })
  return canvas ? canvas.scene : null
}

/** Parsed scene JSON for a canvas id, or null when the canvas is missing. */
export async function canvasScene(page: Page, id: string): Promise<Scene | null> {
  const scene = await canvasSceneJson(page, id)
  if (scene === null) return null
  return scene ? (JSON.parse(scene) as Scene) : { elements: [] }
}

export function liveElements(scene: Scene | null): SceneElement[] {
  return (scene?.elements ?? []).filter((element) => !element.isDeleted)
}

/** Creates a canvas from the CANVASES section header, waits for its editor, and returns its id. */
export async function createCanvasFromSidebar(page: Page): Promise<string> {
  const header = sectionHeader(page)
  await expect(header).toBeVisible()
  await header.hover()
  await page.getByRole('button', { name: 'New canvas', exact: true }).click()

  // The editor tab opens on the freshly created canvas.
  await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.excalidraw').first()).toBeVisible({ timeout: 20_000 })

  const canvases = await listCanvases(page)
  expect(canvases.length).toBeGreaterThan(0)
  return canvases[0].id
}

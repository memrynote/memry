// Spatial canvas M3, linking (bound arrows between item cards). Ported from Electron's
// `canvas-linking.e2e.ts` (#3517).
//
// Interaction path: the NATIVE Excalidraw arrow tool. The card is a plain (unlocked) bindable
// rectangle and the DOM overlay is pointer-events:none, so an arrow-tool drag reaches
// Excalidraw's canvas and binds to the rectangles on hover; no custom connect gesture is needed.
//
// Bound arrows live in the scene blob (no new tables). Persistence and bindings are asserted
// through the scene JSON `canvas_get` returns (Electron's `window.api.canvas.get`), per §18 B4.
// The tool is selected with the stable numeric shortcut '5'; cards are aimed by their overlay DOM
// boundingBox. The canvas helpers live in this file, as in Electron's.
import {
  dismissFirstRunOnboarding,
  ensureDayPanelClosed,
  waitForAppReady
} from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

// Electron's `test.describe.configure({ timeout: 240_000 })`.
const TIMEOUT_MS = 240_000

interface Binding {
  elementId: string
}

interface SceneElement {
  id: string
  type: string
  isDeleted?: boolean
  customData?: { entityId?: string }
  startBinding?: Binding | null
  endBinding?: Binding | null
  boundElements?: { id: string }[] | null
  x?: number
  y?: number
  width?: number
  height?: number
  points?: unknown
}

interface Scene {
  elements?: SceneElement[]
}

/**
 * Electron's `openVault`: the vault is open and the shell is up (a cold first launch opens the
 * vault slowly, so Electron waited 90 s for the sidebar), then its `ready()`.
 */
async function openVault(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
  // Electron's `waitForVaultReady` reads `window.api.vault`, which the Tauri renderer does not
  // carry; `appReady` polls the same status through `vault_get_status`. The rest of it: wait for
  // the tour anchor so the dismissal cannot race the tour's effect.
  await page
    .locator('[data-tour="new-note"]')
    .waitFor({ state: 'attached', timeout: 10_000 })
    .catch(() => {})
  await dismissFirstRunOnboarding(page)
}

async function setSpatialCanvasFlag(page: Page, enabled: boolean): Promise<void> {
  const result = await page.evaluate(
    async (value: boolean) => window.api.settings.setFeaturesSettings({ spatialCanvas: value }),
    enabled
  )
  if (!result?.success) throw new Error(result?.error ?? 'setFeaturesSettings failed')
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

async function seedNote(page: Page, title: string, content: string): Promise<string> {
  const note = await createNote(page, { title, content })
  if (!note?.id) throw new Error(`seedNote failed for ${title}`)
  return note.id
}

/** Dispatch a canvas-item drop at a client point offset from the canvas center. */
async function dropNote(page: Page, noteId: string, dx = 0, dy = 0): Promise<void> {
  await page.evaluate(
    ({ id, ddx, ddy }: { id: string; ddx: number; ddy: number }) => {
      const wrapper = document.querySelector('[data-canvas-editor]') as HTMLElement
      const r = wrapper.getBoundingClientRect()
      const dt = new DataTransfer()
      dt.setData(
        'application/x-memry-canvas-item',
        JSON.stringify({ entityType: 'note', entityId: id })
      )
      const ev = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: r.left + r.width / 2 + ddx,
        clientY: r.top + r.height / 2 + ddy
      })
      Object.defineProperty(ev, 'dataTransfer', { value: dt })
      wrapper.dispatchEvent(ev)
    },
    { id: noteId, ddx: dx, ddy: dy }
  )
}

async function sceneOf(page: Page, canvasId: string): Promise<{ scene: string; parsed: Scene }> {
  const canvas = await invoke<{ scene: string } | null>(page, 'canvas_get', { id: canvasId })
  const scene = canvas?.scene ?? ''
  return { scene, parsed: scene ? (JSON.parse(scene) as Scene) : { elements: [] } }
}

// Same order as Array#sort()'s default (UTF-16 code units of the string form).
const compareStrings = (a: string | null, b: string | null): number => {
  const left = String(a)
  const right = String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

function cardRects(parsed: Scene): SceneElement[] {
  return (parsed.elements ?? []).filter(
    (e) => e.type === 'rectangle' && !e.isDeleted && e.customData?.entityId
  )
}

/** The first live, fully-bound arrow in a scene (undefined until both ends bind). */
function boundArrow(parsed: Scene): SceneElement | undefined {
  return (parsed.elements ?? []).find(
    (e) => e.type === 'arrow' && !e.isDeleted && e.startBinding && e.endBinding
  )
}

/** Both bound element ids of an arrow, sorted. */
function boundIdsOf(arrow: SceneElement): (string | null)[] {
  return [arrow.startBinding!.elementId, arrow.endBinding!.elementId].toSorted(compareStrings)
}

/** Geometry signature that changes when a bound arrow re-routes. */
function arrowGeometry(arrow: SceneElement): string {
  return JSON.stringify({
    x: arrow.x,
    y: arrow.y,
    width: arrow.width,
    height: arrow.height,
    points: arrow.points
  })
}

/** Center of a card's overlay DOM box, in viewport (client) coordinates. */
async function cardCenter(page: Page, noteId: string): Promise<{ x: number; y: number }> {
  const box = await page.locator(`[data-canvas-card-entity="note:${noteId}"]`).boundingBox()
  if (!box) throw new Error(`no bounding box for note:${noteId}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Playwright's `mouse.move(x, y, { steps })`: the pointer moves there in `steps` even moves. */
async function glide(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps: number
): Promise<void> {
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * step) / steps,
      from.y + ((to.y - from.y) * step) / steps
    )
  }
}

test.describe('Spatial canvas — linking (M3)', () => {
  test('connect two cards with a bound arrow; moving a card re-routes it; reload persists', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)
    // The arrow tool opens its style panel over the canvas's leading edge. With the Day Panel
    // open beside the app rail, the canvas is narrow enough that card A's centre sits under that
    // panel and the arrow drag starts on it.
    await ensureDayPanelClosed(page)
    // The canvas widens as the panel animates out; drop only once it settled, since the drops
    // aim at the canvas centre.
    let lastWidth = -1
    await expect
      .poll(async () => {
        const width = (await page.locator('[data-canvas-editor]').boundingBox())?.width ?? 0
        const settled = width === lastWidth
        lastWidth = width
        return settled
      })
      .toBe(true)

    // Two distinct note cards, spread apart so the arrow spans a clear gap.
    const a = await seedNote(page, `LinkA ${Date.now()}`, 'body a')
    const b = await seedNote(page, `LinkB ${Date.now()}`, 'body b')
    await dropNote(page, a, -250, 0)
    await dropNote(page, b, 250, 0)

    const cardA = page.locator(`[data-canvas-card-entity="note:${a}"]`)
    const cardB = page.locator(`[data-canvas-card-entity="note:${b}"]`)
    await expect(cardA).toBeVisible({ timeout: 20000 })
    await expect(cardB).toBeVisible({ timeout: 20000 })
    await expect
      .poll(async () => cardRects((await sceneOf(page, canvasId)).parsed).length, {
        timeout: 15000
      })
      .toBe(2)

    const rectIdA = await cardA.getAttribute('data-canvas-card-id')
    const rectIdB = await cardB.getAttribute('data-canvas-card-id')

    // Draw a native arrow from card A to card B. Focus the canvas on an empty spot (bottom-left,
    // clear of the top toolbar island and bottom New-note button), select the arrow tool via the
    // stable numeric shortcut, then drag center-to-center; Excalidraw binds to the rectangle it
    // started/ended over.
    const editor = (await page.locator('[data-canvas-editor]').boundingBox())!
    await page.mouse.click(editor.x + 30, editor.y + editor.height - 80)
    await page.keyboard.press('5')
    const centerA = await cardCenter(page, a)
    const centerB = await cardCenter(page, b)
    const middle = { x: (centerA.x + centerB.x) / 2, y: (centerA.y + centerB.y) / 2 }
    await page.mouse.move(centerA.x, centerA.y)
    await page.mouse.down()
    await glide(page, centerA, middle, 8)
    await glide(page, middle, centerB, 8)
    await page.mouse.up()

    // A bound arrow lands in the persisted scene, referencing both rectangles.
    await expect
      .poll(async () => !!boundArrow((await sceneOf(page, canvasId)).parsed), { timeout: 15000 })
      .toBe(true)

    let arrow = boundArrow((await sceneOf(page, canvasId)).parsed)!
    expect(boundIdsOf(arrow)).toEqual([rectIdA, rectIdB].toSorted(compareStrings))

    // Binding is two-way: each rectangle lists the arrow in boundElements.
    const rectsById = Object.fromEntries(
      cardRects((await sceneOf(page, canvasId)).parsed).map((r) => [r.id, r])
    )
    expect((rectsById[rectIdA!].boundElements ?? []).some((be) => be.id === arrow.id)).toBe(true)
    expect((rectsById[rectIdB!].boundElements ?? []).some((be) => be.id === arrow.id)).toBe(true)

    const geometryBefore = arrowGeometry(arrow)

    // Move card B and assert the bound arrow re-routes (its end is bound to B). Both cards share
    // a Y, so the arrow runs horizontally across their mid-height, and the freshly drawn arrow
    // stays selected. Grab card B in its LOWER half instead, below the arrow line and clear of the
    // top-end ↗ button, so mousedown hits the filled rectangle and the drag moves the card.
    const boxB = (await page.locator(`[data-canvas-card-entity="note:${b}"]`).boundingBox())!
    const grab = { x: boxB.x + boxB.width * 0.5, y: boxB.y + boxB.height * 0.8 }
    const via = { x: grab.x - 40, y: grab.y + 120 }
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await glide(page, grab, via, 10)
    await glide(page, via, { x: grab.x - 90, y: grab.y + 230 }, 10)
    await page.mouse.up()

    await expect
      .poll(
        async () => {
          const moved = boundArrow((await sceneOf(page, canvasId)).parsed)
          if (!moved) return 'no-bound-arrow'
          return arrowGeometry(moved) === geometryBefore ? 'unchanged' : 'rerouted'
        },
        { timeout: 15000 }
      )
      .toBe('rerouted')

    // Bindings survive the move: same arrow, same two rectangle ids.
    arrow = boundArrow((await sceneOf(page, canvasId)).parsed)!
    expect(boundIdsOf(arrow)).toEqual([rectIdA, rectIdB].toSorted(compareStrings))

    // Reload: the link persists in the restored scene.
    await page.reload()
    await openVault(page)
    const persisted = boundArrow((await sceneOf(page, canvasId)).parsed)
    expect(persisted).toBeTruthy()
    expect(boundIdsOf(persisted!)).toEqual([rectIdA, rectIdB].toSorted(compareStrings))
  })
})

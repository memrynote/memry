// Spatial canvas M1, the canvas surface (local only). Ported from Electron's
// `canvas-surface.e2e.ts` (#3517).
//
// The spatialCanvas flag defaults ON since the M7 rollout, so the cases drive it both ways through
// `settings.setFeaturesSettings`. Canvas pixels are not assertable; persistence is asserted
// through the scene JSON `canvas_get` returns (element count and type), per the design spec
// (§18 B4).
import {
  canvasScene,
  createCanvasFromSidebar,
  liveElements,
  openVault,
  setSpatialCanvasFlag
} from '../../harness/canvas'
import { PointerDrag } from '../../harness/pointer-drag'
import { test, expect } from '../../harness/test'

// Each case boots the app up to four times (initial, a reload per flag write, the persistence
// reload); Electron gave the describe 300 s.
const TIMEOUT_MS = 300_000

test.describe('Spatial canvas — surface (M1)', () => {
  test('flag off shows no sidebar section; enabled: create, draw, reload persists ink', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)

    // Flag off: zero user-visible change. Turned off explicitly: the default has been ON since
    // the M7 rollout, so the gate is only observable here.
    await setSpatialCanvasFlag(page, false)
    await expect(page.getByRole('button', { name: /Canvases section/ })).toHaveCount(0)

    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)

    // Freedraw ink: focus the canvas, select the draw tool, multi-step drag.
    const box = await page.locator('[data-canvas-editor]').boundingBox()
    if (!box) throw new Error('canvas editor has no bounding box')
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    // Electron clicked the canvas to focus it, then pressed the tool keys. The Tauri driver
    // sends a click and a drag as mouse events only, which neither focus the Excalidraw
    // container nor reach its pointer handlers, so the click and the drag are pointer events
    // (`harness/pointer-drag.ts`) and the container takes focus for the keys.
    await (await PointerDrag.press(page, { x: cx, y: cy + 40 })).release()
    await page.locator('.excalidraw-container').first().focus()
    // Freedraw has two shortcuts (7 and X); pressing both is idempotent and covers either
    // binding without depending on toolbar DOM internals.
    await page.keyboard.press('7')
    await page.keyboard.press('x')
    const stroke = await PointerDrag.press(page, { x: cx - 120, y: cy - 20 })
    await stroke.glide({ x: cx + 140, y: cy + 90 }, 14)
    await stroke.release()

    // The debounced save lands in the data db (no reliance on quit-flush here).
    await expect
      .poll(async () => liveElements(await canvasScene(page, canvasId)).length, {
        timeout: 15_000
      })
      .toBeGreaterThan(0)

    const before = liveElements(await canvasScene(page, canvasId))
    const freedrawCount = before.filter((element) => element.type === 'freedraw').length
    expect(freedrawCount).toBeGreaterThan(0)

    // Reload: flag and scene persist, the restored tab mounts the editor again.
    await page.reload()
    await openVault(page)

    const after = liveElements(await canvasScene(page, canvasId))
    expect(after.filter((element) => element.type === 'freedraw').length).toBe(freedrawCount)
    await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 20_000 })
  })

  test('restored canvas tab shows a placeholder when the flag is off', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)

    // Tab restore cannot gate hidden-phase tabs ('canvas' is not in FEATURE_KEYS): the flag gate
    // is CanvasPage's placeholder. setSpatialCanvasFlag reloads, so the canvas tab is restored
    // flag-off.
    await setSpatialCanvasFlag(page, false)

    await expect(page.locator('[data-canvas-placeholder]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.excalidraw')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Canvases section/ })).toHaveCount(0)
  })
})

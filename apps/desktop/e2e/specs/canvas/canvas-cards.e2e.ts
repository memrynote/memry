// Spatial canvas M2, item cards (rectangle plus read-only overlay preview). Ported from Electron's
// `canvas-cards.e2e.ts` (#3517).
//
// Cards reference real entities by id (no content copied). The drop is driven by a synthetic
// DragEvent carrying the canvas MIME, as Electron's spec did; everything else goes through the
// commands the renderer calls. Persistence and no-copy are asserted through the scene JSON
// `canvas_get` returns, per the design spec (§18 B4).
import {
  canvasSceneJson,
  createCanvasFromSidebar,
  openVault,
  setSpatialCanvasFlag,
  type Scene,
  type SceneElement
} from '../../harness/canvas'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { createTask } from '../../harness/tasks'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

async function seedNote(page: Page, title: string, content: string): Promise<string> {
  const note = await createNote(page, { title, content })
  if (!note?.id) throw new Error(`seedNote failed for ${title}`)
  return note.id
}

/** A task in the vault's first project, as Electron's `seedTask` made it. */
async function seedTask(page: Page, title: string): Promise<string> {
  const list = await invoke<{ projects: { id: string }[] }>(page, 'tasks_project_list')
  const projectId = list.projects[0]?.id
  if (!projectId) throw new Error(`seedTask failed for ${title}: no project`)
  return createTask(page, projectId, title)
}

/** Dispatches a canvas-item drop at a client point (defaults to the canvas centre). */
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

/**
 * Drags a sidebar note row's payload (tab data plus the canvas MIME, as
 * `virtualized-notes-tree.tsx` sets it) over the window, then drops it on whatever element sits at
 * the canvas centre. Unlike `dropNote`, the drop goes through the pane's native split zones,
 * which mount over the pane during a sidebar drag (#7354).
 */
async function dragSidebarNoteToCanvasCentre(page: Page, noteId: string, title: string) {
  const payload = {
    tab: JSON.stringify({ type: 'note', title, path: `/notes/${noteId}`, entityId: noteId }),
    item: JSON.stringify({ entityType: 'note', entityId: noteId })
  }
  await page.evaluate((p: typeof payload) => {
    const dt = new DataTransfer()
    dt.setData('application/x-memry-tab', p.tab)
    dt.setData('application/x-memry-canvas-item', p.item)
    ;(window as unknown as { __sidebarDrag: DataTransfer }).__sidebarDrag = dt
    const ev = new DragEvent('dragenter', { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'dataTransfer', { value: dt })
    document.querySelector('[data-canvas-editor]')!.dispatchEvent(ev)
  }, payload)
  await expect(page.getByTestId('native-drop-zones')).toHaveCount(1, { timeout: 10_000 })
  await page.evaluate(() => {
    const dt = (window as unknown as { __sidebarDrag: DataTransfer }).__sidebarDrag
    const r = document.querySelector('[data-canvas-editor]')!.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const target = document.elementFromPoint(x, y)!
    for (const type of ['dragover', 'drop', 'dragend']) {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
      Object.defineProperty(ev, 'dataTransfer', { value: dt })
      target.dispatchEvent(ev)
    }
  })
}

async function sceneOf(page: Page, canvasId: string): Promise<{ scene: string; parsed: Scene }> {
  const scene = (await canvasSceneJson(page, canvasId)) ?? ''
  return { scene, parsed: scene ? (JSON.parse(scene) as Scene) : { elements: [] } }
}

function cardRects(parsed: Scene | null): SceneElement[] {
  return (parsed?.elements ?? []).filter(
    (e) => e.type === 'rectangle' && !e.isDeleted && e.customData?.entityId
  )
}

const TIMEOUT_MS = 240_000

test.describe('Spatial canvas — item cards (M2)', () => {
  test('drop a note → referencing card (no content copied) + ↗ opens the note tab', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)

    const marker = `BODYMARKER_${Date.now()}`
    const title = `Alpha ${Date.now()}`
    const noteId = await seedNote(page, title, `secret ${marker} body`)

    await dropNote(page, noteId)

    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(card).toContainText(title, { timeout: 20_000 })

    // Referencing, not copying: the scene holds a rectangle with the note id in customData but
    // never the note body.
    await expect
      .poll(async () => cardRects((await sceneOf(page, canvasId)).parsed).length, {
        timeout: 15_000
      })
      .toBeGreaterThan(0)
    const { scene, parsed } = await sceneOf(page, canvasId)
    expect(cardRects(parsed).some((r) => r.customData?.entityId === noteId)).toBe(true)
    expect(scene).not.toContain(marker)

    // ↗ redirect opens the note in its own tab.
    await card.getByRole('button', { name: 'Open in tab' }).click()
    await expect(page.getByRole('tab', { name: title })).toBeVisible({ timeout: 20_000 })
  })

  test('a sidebar note dropped on the canvas centre makes a card, not a tab (#7354)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)

    const title = `Sidebar Drop ${Date.now()}`
    const noteId = await seedNote(page, title, 'body')

    await dragSidebarNoteToCanvasCentre(page, noteId, title)

    await expect(page.locator(`[data-canvas-card-entity="note:${noteId}"]`)).toBeVisible({
      timeout: 20_000
    })
    await expect
      .poll(
        async () =>
          cardRects((await sceneOf(page, canvasId)).parsed).some(
            (r) => r.customData?.entityId === noteId
          ),
        { timeout: 15_000 }
      )
      .toBe(true)
    await expect(page.getByRole('tab', { name: title })).toHaveCount(0)
  })

  test('card reflects a title edit made elsewhere, then goes dangling on delete', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)

    const title = `Beta ${Date.now()}`
    const noteId = await seedNote(page, title, 'body')
    await dropNote(page, noteId)

    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toContainText(title, { timeout: 20_000 })

    const renamed = `Renamed ${Date.now()}`
    await invoke(page, 'notes_rename', { id: noteId, newTitle: renamed })
    await expect(card).toContainText(renamed, { timeout: 20_000 })

    // Electron's `notes.delete(id)`: the default delete, not a permanent one.
    await invoke(page, 'notes_delete', { id: noteId, permanent: null })
    await expect(card).toHaveAttribute('data-canvas-card-state', 'dangling', { timeout: 20_000 })
  })

  test('capture-first: the Add card picker creates a note card on the canvas', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)

    await page.getByTestId('canvas-add-card').click()
    await page.getByTestId('canvas-add-create-note').click()

    await expect(page.locator('[data-canvas-card-id]')).toHaveCount(1, { timeout: 20_000 })
    await expect
      .poll(async () => cardRects((await sceneOf(page, canvasId)).parsed).length, {
        timeout: 15_000
      })
      .toBe(1)
  })

  test('the Add card picker places an existing task card on the canvas', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)

    const title = `Canvas Task ${Date.now()}`
    await seedTask(page, title)

    await page.getByTestId('canvas-add-card').click()
    // The picker debounces search 150 ms after the query changes (use-canvas-add-search.ts).
    // Fill once and poll for the row: re-filling on every poll tick clears the query to '' first,
    // which resets the results and races the very debounce it is trying to observe.
    await page.getByTestId('canvas-add-input').fill(title)
    await expect
      .poll(async () => page.locator('[data-testid^="canvas-add-item-task:"]').count(), {
        timeout: 10_000
      })
      .toBeGreaterThan(0)

    await page.locator('[data-testid^="canvas-add-item-task:"]').first().click()

    await expect(page.locator('[data-canvas-card-id]')).toHaveCount(1, { timeout: 20_000 })
    await expect
      .poll(
        async () => {
          const rects = cardRects((await sceneOf(page, canvasId)).parsed)
          return rects.filter((r) => r.customData?.entityType === 'task').length
        },
        { timeout: 15_000 }
      )
      .toBe(1)
  })

  test('overlay stays synced on pan and virtualizes off-screen cards', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)

    const noteId = await seedNote(page, `Grid ${Date.now()}`, 'body')
    // Spread cards far apart so most fall outside the padded viewport.
    for (let i = 0; i < 8; i++) {
      await dropNote(page, noteId, (i - 4) * 900, 0)
    }
    await expect
      .poll(async () => cardRects((await sceneOf(page, canvasId)).parsed).length, {
        timeout: 15_000
      })
      .toBe(8)

    // Virtualization: fewer cards are mounted than exist in the scene.
    const mounted = await page.locator('[data-canvas-card-id]').count()
    expect(mounted).toBeGreaterThan(0)
    expect(mounted).toBeLessThan(8)

    // Pan updates the overlay's scroll stamp (imperative transform sync).
    const scrollStamp = () =>
      page
        .locator('[data-canvas-overlay]')
        .evaluate((el: HTMLElement) => el.parentElement?.getAttribute('data-scroll-x'))
    const before = await scrollStamp()
    const box = (await page.locator('[data-canvas-editor]').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(600, 0)
    await expect.poll(scrollStamp, { timeout: 10_000 }).not.toBe(before)
  })
})

// Spatial canvas M6, in-place live editing. Ported from Electron's `canvas-editing.e2e.ts`
// (#3517).
//
// Double-click promotes ONE card to active; click-away/Escape returns to idle. ↗ redirect stays
// distinct from editing (matrix #20). Electron read notes, tasks, events and canvases through
// `window.api`; here the same reads go to the `notes_*`, `tasks_*`, `calendar_*` and `canvas_*`
// commands those services call. The canvas helpers live in this file, as in Electron's.
import {
  dismissFirstRunOnboarding,
  setOpenPagesInNewTab,
  waitForAppReady
} from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { typeInEditor } from '../../harness/editor'
import { createNote, getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { createTask } from '../../harness/tasks'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

// Electron's `test.describe.configure({ timeout: 240_000 })`.
const TIMEOUT_MS = 240_000

interface SceneElement {
  type: string
  isDeleted?: boolean
  customData?: { entityId?: string; entityType?: string }
}

/**
 * Electron's `openVault`: the vault is open and the shell is up (Electron waited 90 s for the
 * sidebar), then its `ready()`.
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

async function noteContent(page: Page, noteId: string): Promise<string> {
  return (await getNote(page, noteId))?.content ?? ''
}

async function sceneElements(page: Page, canvasId: string): Promise<SceneElement[]> {
  const canvas = await invoke<{ scene: string } | null>(page, 'canvas_get', { id: canvasId })
  const parsed = canvas?.scene
    ? (JSON.parse(canvas.scene) as { elements?: SceneElement[] })
    : { elements: [] }
  return parsed.elements ?? []
}

/**
 * Dispatches a canvas-item drop at a client point offset from the center of the `editor`th
 * mounted canvas editor.
 */
async function dropItem(
  page: Page,
  entityType: string,
  entityId: string,
  dx = 0,
  dy = 0,
  editor = 0
): Promise<void> {
  await page.evaluate(
    ({
      type,
      id,
      ddx,
      ddy,
      nth
    }: {
      type: string
      id: string
      ddx: number
      ddy: number
      nth: number
    }) => {
      const wrapper = document.querySelectorAll('[data-canvas-editor]')[nth] as HTMLElement
      const r = wrapper.getBoundingClientRect()
      const dt = new DataTransfer()
      dt.setData(
        'application/x-memry-canvas-item',
        JSON.stringify({ entityType: type, entityId: id })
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
    { type: entityType, id: entityId, ddx: dx, ddy: dy, nth: editor }
  )
}

const dropNote = (page: Page, noteId: string, dx = 0, dy = 0) =>
  dropItem(page, 'note', noteId, dx, dy)

/**
 * Focus a split-view pane by its data-pane-id. A real mouse click is unreliable here: the tab
 * bar is a drag region that swallows synthetic clicks, and the content area below it is
 * Excalidraw's own canvas. Dispatching a bubbling click directly on the pane's root element lands
 * exactly on tab-pane.tsx's `onClick` (SET_ACTIVE_GROUP) without depending on what's rendered
 * inside it.
 */
async function focusPane(page: Page, paneId: string): Promise<void> {
  await page.evaluate((id: string) => {
    const pane = document.querySelector(`[data-testid="tab-pane"][data-pane-id="${id}"]`)
    pane?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }, paneId)
}

/** Double-click the visual center of a card's overlay div. */
async function dblclickCard(page: Page, entity: string): Promise<void> {
  const box = await page.locator(`[data-canvas-card-entity="${entity}"]`).boundingBox()
  if (!box) throw new Error(`no card box for ${entity}`)
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
}

/**
 * Electron's `keyboard.press('Meta+[')` (Control elsewhere). The driver gives a punctuation key
 * its character as `code` (`[`, not `BracketLeft`), and Excalidraw matches ⌘[ and ⌘] by `code`,
 * so the chord is dispatched in the page with the physical code, to the focused element as the
 * driver does.
 */
async function pressBracketChord(page: Page, key: '[' | ']'): Promise<void> {
  await page.evaluate(
    ({ k, mac }: { k: string; mac: boolean }) => {
      const init: KeyboardEventInit = {
        key: k,
        code: k === '[' ? 'BracketLeft' : 'BracketRight',
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true
      }
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', init))
      target.dispatchEvent(new KeyboardEvent('keyup', init))
    },
    { k: key, mac: process.platform === 'darwin' }
  )
}

/** Seed a task in the inbox (or first) project through the tasks commands. */
async function seedTask(page: Page, title: string): Promise<string> {
  const list = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
    page,
    'tasks_project_list'
  )
  const projectId = list.projects.find((p) => p.isInbox)?.id ?? list.projects[0]?.id
  if (!projectId) throw new Error(`seedTask failed for ${title}`)
  return createTask(page, projectId, title)
}

/** Rectangles of live cards for `entityId` (any entity when omitted) in the persisted scene. */
async function cardRectCount(page: Page, canvasId: string, entityId?: string): Promise<number> {
  return (await sceneElements(page, canvasId)).filter(
    (e) =>
      e.type === 'rectangle' &&
      !e.isDeleted &&
      (entityId === undefined ? !!e.customData?.entityId : e.customData?.entityId === entityId)
  ).length
}

test.describe('Spatial canvas — in-place editing (M6)', () => {
  test('double-click activates one card; Escape and click-away return to idle', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const noteId = await seedNote(page, `Active ${Date.now()}`, 'body')
    await dropNote(page, noteId)

    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await expect(card).toHaveAttribute('data-canvas-card-state', 'ready', { timeout: 20000 })

    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })

    await page.keyboard.press('Escape')
    await expect(card).not.toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })

    // Re-activate, then click-away on empty canvas returns to idle.
    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
    const wrap = (await page.locator('[data-canvas-editor]').boundingBox())!
    await page.mouse.click(wrap.x + 20, wrap.y + 20)
    await expect(card).not.toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
  })

  // M7 guard regression. The lock only triggers when the same note is live in ANOTHER visible
  // pane; a single-pane canvas can never reach that state (tab-pane.tsx mounts only each group's
  // active tab). So this asserts the guard does NOT over-trigger and silently break M6's happy
  // path. The positive split-view case is covered below by a real split, driven by the
  // renderer-level ⌘\ / Ctrl+\ keyboard command (`tabs.splitRight`).
  test('an unlocked note card still activates (M7 guard does not over-trigger)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const noteId = await seedNote(page, `Unlocked ${Date.now()}`, 'body')
    await dropNote(page, noteId)

    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await expect(card).not.toHaveAttribute('data-canvas-card-locked', 'true')

    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
  })

  // Split-view co-edit (#1504): the tab's ContentArea binds the local Y.Doc with no session, the
  // card acquires that same registry entry, so the whole-markdown save is suppressed on both and
  // there is nothing to clobber. This e2e vault is the signed-out population, so it pins that
  // they can edit. Split with the renderer's own ⌘\ / Ctrl+\ shortcut, open the seeded note in the
  // new pane so it becomes that pane's ACTIVE tab, then refocus the canvas pane.
  test('a note open in the split pane no longer locks the canvas card (shared local Y.Doc)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)
    const title = `Split Lock ${Date.now()}`
    const noteId = await seedNote(page, title, 'body')
    await dropNote(page, noteId)

    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })

    // The card being visible only proves the React scene state updated; the persister debounces
    // the save. Poll the persisted scene before splitting, so the split can't race it.
    await expect.poll(() => cardRectCount(page, canvasId, noteId), { timeout: 20000 }).toBe(1)

    // The canvas pane is the only (and therefore active) pane right now.
    const canvasPaneId = await page
      .locator('[data-testid="tab-pane"]')
      .first()
      .getAttribute('data-pane-id')

    await page.keyboard.press(`${MOD}+\\`)
    await expect(page.locator('[data-testid="tab-pane"]')).toHaveCount(2, { timeout: 20000 })

    // SPLIT_VIEW clones the active (canvas) tab into the new pane and leaves activeGroupId
    // untouched, so the new pane is the one NOT currently active. Read its id once, up front.
    const newPaneId = await page
      .locator('[data-testid="tab-pane"][data-pane-active="false"]')
      .getAttribute('data-pane-id')
    const newPane = page.locator(`[data-testid="tab-pane"][data-pane-id="${newPaneId}"]`)
    await focusPane(page, newPaneId!)
    await expect(newPane).toHaveAttribute('data-pane-active', 'true')

    // Open the seeded note in the now-focused new pane via the test-only hook (App.tsx's openTab
    // has no groupId, so it targets whichever pane is focused).
    await page.evaluate(
      ({ id, t }: { id: string; t: string }) => {
        window.dispatchEvent(new CustomEvent('memry:test-open-note', { detail: { id, title: t } }))
      },
      { id: noteId, t: title }
    )
    await expect(page.getByRole('tab', { name: title })).toBeVisible({ timeout: 20000 })
    // The new pane's cloned canvas tab is now a background tab there, so its CanvasPage unmounts;
    // until it does there are two DOM nodes for this card.
    await expect(page.locator('[data-canvas-editor]')).toHaveCount(1, { timeout: 20000 })

    // Refocus the canvas pane.
    await focusPane(page, canvasPaneId!)
    const canvasPane = page.locator(`[data-testid="tab-pane"][data-pane-id="${canvasPaneId}"]`)
    await expect(canvasPane).toHaveAttribute('data-pane-active', 'true')

    // The card is not locked, and double-click really does activate it.
    await expect(card).not.toHaveAttribute('data-canvas-card-locked', 'true')
    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })

    // The edit made on the card while the note is live in the other pane lands exactly once.
    const marker = `SPLITEDIT_${Date.now()}`
    const cardEditor = page.locator('[data-canvas-active-card] [contenteditable="true"]').first()
    await cardEditor.click()
    // Electron's `pressSequentially(text, { delay: 20 })`: key actions put no text into a
    // contenteditable, so the text goes in one `insertText` per character (`typeInEditor`).
    await typeInEditor(page, ` ${marker}`)
    await expect
      .poll(
        async () => ((await noteContent(page, noteId)).match(new RegExp(marker, 'g')) ?? []).length,
        { timeout: 20000 }
      )
      .toBe(1)
  })

  // Two live editors of one canvas (#7409): ⌘\ / Ctrl+\ clones the canvas tab into a second
  // pane, so both panes mount an editor. A card dropped in one shows in the other, and a card then
  // dropped in the other saves over the first one instead of keeping it as a conflict copy.
  test("a canvas open in two panes shows each pane the other's edits, without a conflict copy", async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)
    const first = await seedNote(page, `Left ${Date.now()}`, 'left')
    const second = await seedNote(page, `Right ${Date.now()}`, 'right')

    await page.keyboard.press(`${MOD}+\\`)
    await expect(page.locator('[data-canvas-editor]')).toHaveCount(2, { timeout: 20000 })
    await expect(page.locator('.excalidraw')).toHaveCount(2, { timeout: 20000 })

    await dropItem(page, 'note', first, 0, 0, 0)
    await expect.poll(() => cardRectCount(page, canvasId, first), { timeout: 20000 }).toBe(1)
    // The other pane took the save in: the card is drawn in both.
    await expect(page.locator(`[data-canvas-card-entity="note:${first}"]`)).toHaveCount(2, {
      timeout: 20000
    })

    await dropItem(page, 'note', second, 0, 0, 1)
    await expect.poll(() => cardRectCount(page, canvasId, second), { timeout: 20000 }).toBe(1)
    expect(await cardRectCount(page, canvasId, first)).toBe(1)
    await expect(page.locator(`[data-canvas-card-entity="note:${second}"]`)).toHaveCount(2, {
      timeout: 20000
    })
    const list = await invoke<{ canvases: { id: string }[] }>(page, 'canvas_list')
    expect(list.canvases.map((c) => c.id)).toEqual([canvasId])
  })

  test('↗ redirect and double-click do not cross-fire (matrix #20)', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)
    const title = `Redirect ${Date.now()}`
    const noteId = await seedNote(page, title, 'body')
    await dropNote(page, noteId)

    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await expect
      .poll(async () => (await cardRectCount(page, canvasId, noteId)) > 0, { timeout: 20000 })
      .toBe(true)
    // No hover on the card itself: it's pointer-events:none (the canvas beneath owns
    // hit-testing). The ↗ button is the interactive region.
    // DEBUG(e2ecanvasb): windows-x64 never opens the tab; probe what the click hits.
    const probe = () =>
      page.evaluate((sel: string) => {
        const b = document.querySelector(`${sel} [data-canvas-redirect]`) as HTMLElement | null
        if (!b) return { none: true }
        const r = b.getBoundingClientRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        const top = document.elementFromPoint(cx, cy)
        const topR = document.elementFromPoint(Math.round(cx), Math.round(cy))
        const desc = (el: Element | null) =>
          el ? `${el.tagName}.${(el.getAttribute('class') ?? '').slice(0, 60)}` : 'null'
        return {
          dpr: window.devicePixelRatio,
          inner: [window.innerWidth, window.innerHeight],
          box: [r.x, r.y, r.width, r.height],
          top: desc(top),
          topRounded: desc(topR),
          tabs: Array.from(document.querySelectorAll('[role="tab"]')).map((t) => t.textContent),
          ua: navigator.userAgent
        }
      }, `[data-canvas-card-entity="note:${noteId}"]`)
    console.log('E2ECANVASB-PROBE before', JSON.stringify(await probe()))
    await page.evaluate(() => {
      const w = window as unknown as { __e2eClicks: string[] }
      w.__e2eClicks = []
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click'])
        window.addEventListener(
          type,
          (e) =>
            w.__e2eClicks.push(
              `${type}@${(e as MouseEvent).clientX},${(e as MouseEvent).clientY}>${(e.target as Element).tagName}.${((e.target as Element).getAttribute('class') ?? '').slice(0, 40)}`
            ),
          true
        )
    })
    await card.getByRole('button', { name: 'Open in tab' }).click()
    console.log(
      'E2ECANVASB-PROBE clicks',
      JSON.stringify(
        await page.evaluate(() => (window as unknown as { __e2eClicks: string[] }).__e2eClicks)
      )
    )
    console.log('E2ECANVASB-PROBE after', JSON.stringify(await probe()))
    await expect(page.getByRole('tab', { name: title })).toBeVisible({ timeout: 20000 })
    // Redirect activates the note tab, so the canvas card unmounts. Return to the canvas before
    // checking that the redirect did not activate the card.
    await page
      .getByRole('tab', { name: /Canvas|Untitled canvas/ })
      .first()
      .click()
    await expect(card).toBeVisible({ timeout: 20000 })
    await expect(card).not.toHaveAttribute('data-canvas-card-state', 'active')
  })

  test('double-click a note card edits its body in place; persists + tab reflects live (matrix #18)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const noteId = await seedNote(page, `Edit ${Date.now()}`, 'start')
    await dropNote(page, noteId)
    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })

    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
    const marker = `INPLACE_${Date.now()}`
    const editor = page
      .locator(
        '[data-canvas-active-card] .bn-container [contenteditable="true"], [data-canvas-active-card] [contenteditable="true"]'
      )
      .first()
    await editor.click()
    // Electron's `pressSequentially(text, { delay: 20 })`: key actions put no text into a
    // contenteditable, so the text goes in one `insertText` per character (`typeInEditor`).
    await typeInEditor(page, ` ${marker}`)
    await page.mouse.click(10, 10) // click-away flushes + deactivates

    await expect.poll(() => noteContent(page, noteId), { timeout: 20000 }).toContain(marker)
  })

  // Regression for the M6 restore-wipe bug: an in-session CanvasPage remount (tab switch away and
  // back) must NOT lose the cards. The unmount flush once serialized a torn-down Excalidraw (0
  // elements) and persisted an empty scene over the real one.
  test('cards survive an in-session canvas remount (restore regression)', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    // Tabs are reused by default, so the canvas would replace the Home tab this test switches
    // to. Give each opened page its own tab.
    await setOpenPagesInNewTab(page, true)
    const canvasId = await createCanvasFromSidebar(page)
    const title = `Restore ${Date.now()}`
    const noteId = await seedNote(page, title, 'body')
    await dropNote(page, noteId)
    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })

    // The card rectangle (with customData) is persisted before the remount.
    await expect.poll(() => cardRectCount(page, canvasId, noteId), { timeout: 20000 }).toBe(1)

    // Force a clean in-session remount: switch to the Home tab (this UNMOUNTS the canvas;
    // tab-content renders only the active tab) then switch back.
    await page.getByRole('tab', { name: /Home/ }).first().click()
    await expect(page.locator('[data-canvas-editor]')).toHaveCount(0, { timeout: 20000 })
    await page
      .getByRole('tab', { name: /Canvas|Untitled canvas/ })
      .first()
      .click()
    await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 25000 })

    // The unmount must not have wiped the persisted scene…
    await expect.poll(() => cardRectCount(page, canvasId, noteId), { timeout: 20000 }).toBe(1)
    // …and the overlay card re-renders on the restored scene.
    await expect(card).toBeVisible({ timeout: 20000 })
  })

  // Matrix #19, sequential consistency with no duplicate or echo, in a SINGLE pane: switching to
  // the note tab unmounts the canvas, so the two editors here are sequential. An edit made on the
  // card is persisted exactly ONCE, and re-opening the note in a tab shows it with no echo.
  test('card edit persists once and stays consistent when reopened in a tab (matrix #19)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const title = `Coedit ${Date.now()}`
    const noteId = await seedNote(page, title, 'seed')
    await dropNote(page, noteId)
    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })

    // Edit the note body in place on the card. Keep the card active so its editor's debounced
    // save runs.
    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
    const marker = `COEDIT_${Date.now()}`
    const cardEditor = page.locator('[data-canvas-active-card] [contenteditable="true"]').first()
    await cardEditor.click()
    // Electron's `pressSequentially(text, { delay: 20 })`: key actions put no text into a
    // contenteditable, so the text goes in one `insertText` per character (`typeInEditor`).
    await typeInEditor(page, ` ${marker}`)

    const markerCount = async (): Promise<number> =>
      ((await noteContent(page, noteId)).match(new RegExp(marker, 'g')) ?? []).length
    // Persisted exactly once: no duplicate blocks from the card editor.
    await expect.poll(markerCount, { timeout: 20000 }).toBe(1)

    // Deactivate (click empty canvas), then re-open the note in a tab (↗).
    const wrap = (await page.locator('[data-canvas-editor]').boundingBox())!
    await page.mouse.click(wrap.x + 20, wrap.y + 20)
    await expect(card).not.toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
    await card.getByRole('button', { name: 'Open in tab' }).click()
    await expect(page.getByRole('tab', { name: title })).toBeVisible({ timeout: 20000 })

    // The tab editor reflects the saved edit, and mounting a second editor over the same note
    // introduced no echo or duplication.
    const tabEditor = page.locator('.bn-container [contenteditable="true"]').first()
    await expect(tabEditor).toContainText(marker, { timeout: 20000 })
    await expect.poll(markerCount, { timeout: 20000 }).toBe(1)
  })

  test('double-click a task card edits fields in place; persists via tasks IPC (matrix #22 task)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const taskId = await seedTask(page, `Canvas Task ${Date.now()}`)
    await dropItem(page, 'task', taskId)

    const card = page.locator(`[data-canvas-card-entity="task:${taskId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await dblclickCard(page, `task:${taskId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })

    const newTitle = `Renamed ${Date.now()}`
    const titleInput = page.locator('[data-canvas-active-card] input[data-canvas-task-title]')
    await titleInput.fill(newTitle)
    await page.mouse.click(10, 10)

    await expect
      .poll(
        async () =>
          (await invoke<{ title: string } | null>(page, 'tasks_get', { id: taskId }))?.title ?? '',
        { timeout: 20000 }
      )
      .toBe(newTitle)
  })

  test('double-click an event card edits it in place; persists via calendar IPC (matrix #22 event)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const start = new Date()
    start.setHours(10, 0, 0, 0)
    const created = await invoke<{ event: { id: string } | null }>(page, 'calendar_create_event', {
      input: {
        title: 'Canvas Event',
        startAt: start.toISOString(),
        isAllDay: false,
        timezone: 'UTC'
      }
    })
    const eventId = created.event?.id ?? ''
    await dropItem(page, 'calendar_event', eventId)

    const card = page.locator(`[data-canvas-card-entity="calendar_event:${eventId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await dblclickCard(page, `calendar_event:${eventId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })

    const newTitle = `Event ${Date.now()}`
    await page.locator('[data-canvas-active-card] input').first().fill(newTitle)
    // Save fires on pointerdown (calendar form pattern).
    await page.getByRole('button', { name: /Save/ }).click()

    await expect
      .poll(
        async () =>
          (await invoke<{ title: string } | null>(page, 'calendar_get_event', { id: eventId }))
            ?.title ?? '',
        { timeout: 20000 }
      )
      .toBe(newTitle)
  })

  test('40-card canvas with one active editor: off-screen cards unmount (matrix #16/#21)', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    const canvasId = await createCanvasFromSidebar(page)
    const noteId = await seedNote(page, `Perf ${Date.now()}`, 'body')
    for (let i = 0; i < 40; i++) {
      await dropNote(page, noteId, (i % 8) * 320 - 1200, Math.floor(i / 8) * 220 - 500)
    }
    // Activate one card with a raw dblclick at its center (cards are pointer-events:none previews;
    // the wrapper's capture-phase dblclick listener does its own hit-test). The grid spans well
    // beyond the viewport to force virtualization, so only pick a card whose center falls inside
    // the canvas wrapper, clear of the window-chrome strip.
    const wrapperBox = await page.locator('[data-canvas-editor]').boundingBox()
    if (!wrapperBox) throw new Error('no canvas wrapper box')
    const margin = 40
    const safeLeft = wrapperBox.x + margin
    const safeTop = Math.max(wrapperBox.y, 60) + margin
    const safeRight = wrapperBox.x + wrapperBox.width - margin
    const safeBottom = wrapperBox.y + wrapperBox.height - margin
    const cardLoc = page.locator('[data-canvas-card-id]')
    const mountedBefore = await cardLoc.count()
    let activated = false
    for (let i = 0; i < mountedBefore; i++) {
      const box = await cardLoc.nth(i).boundingBox()
      if (!box) continue
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      if (cx < safeLeft || cx > safeRight || cy < safeTop || cy > safeBottom) continue
      await page.mouse.dblclick(cx, cy)
      activated = true
      break
    }
    if (!activated) throw new Error('no clickable card found within the visible canvas rect')
    await expect(page.locator('[data-canvas-active-card]')).toHaveCount(1, { timeout: 20000 })

    // Scene persistence is debounced: poll until all 40 drops have flushed.
    await expect
      .poll(() => cardRectCount(page, canvasId), { timeout: 20000 })
      .toBeGreaterThanOrEqual(40)
    const total = await cardRectCount(page, canvasId)
    const mounted = await page.locator('[data-canvas-card-id]').count()
    expect(mounted).toBeLessThan(total)
    // Exactly one active editor.
    expect(await page.locator('[data-canvas-active-card]').count()).toBe(1)
  })

  // PR #899 headline invariant: a card renders at full editor fidelity in BOTH states;
  // double-click only toggles writability, so activating must not resize or move the card.
  test('double-click does not shift a note card (zero layout shift)', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const noteId = await seedNote(
      page,
      `NoShift ${Date.now()}`,
      '# Heading\n\nSome body text that gives the card real height.\n\n- one\n- two'
    )
    await dropNote(page, noteId)
    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await expect(card).toHaveAttribute('data-canvas-card-state', 'ready', { timeout: 20000 })

    const idleBox = await card.boundingBox()
    if (!idleBox) throw new Error('no idle card box')
    await page.screenshot({ path: 'test-results/live-cards/note-idle.png' })

    await dblclickCard(page, `note:${noteId}`)
    await expect(card).toHaveAttribute('data-canvas-card-state', 'active', { timeout: 20000 })
    const activeBox = await card.boundingBox()
    if (!activeBox) throw new Error('no active card box')
    await page.screenshot({ path: 'test-results/live-cards/note-active.png' })

    // Same geometry within a sub-pixel tolerance: activation toggles writability, not size or
    // position.
    expect(Math.abs(activeBox.x - idleBox.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(activeBox.y - idleBox.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(activeBox.width - idleBox.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(activeBox.height - idleBox.height)).toBeLessThanOrEqual(1)
  })

  // The reported bug: an idle note card showed raw {task:<id>} markers as plain text. Cards share
  // the editor's markdown load chain, so an inline task marker renders as the task block.
  test('a note card renders {task:} markers as task blocks, not raw text', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const taskTitle = `Linked ${Date.now()}`
    const taskId = await seedTask(page, taskTitle)
    const noteId = await seedNote(
      page,
      `Markers ${Date.now()}`,
      `# Notes\n\n- [ ] ${taskTitle} {task:${taskId}}`
    )
    await dropNote(page, noteId)
    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })
    await expect(card).toHaveAttribute('data-canvas-card-state', 'ready', { timeout: 20000 })

    // The inline {task:} marker renders as a real task block (structural, so it does not race
    // the linked task's async live-title resolution).
    await expect(card.locator('[data-content-type="taskBlock"]')).toBeVisible({ timeout: 20000 })
    // The heading renders too, proving the body loaded at editor fidelity.
    await expect(card).toContainText('Notes', { timeout: 20000 })
    await page.screenshot({ path: 'test-results/live-cards/note-task-marker.png' })
    // …and the raw marker never leaks as plain text, the reported bug.
    await expect(card).not.toContainText('{task:')
  })

  test('⌘[ and ⌘] belong to Excalidraw layer ordering, not tab history', async ({ page }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await setSpatialCanvasFlag(page, true)
    await createCanvasFromSidebar(page)
    const noteId = await seedNote(page, `Layers ${Date.now()}`, 'body')
    await dropNote(page, noteId)
    const card = page.locator(`[data-canvas-card-entity="note:${noteId}"]`)
    await expect(card).toBeVisible({ timeout: 20000 })

    // Home sits behind the canvas tab, so a tab-history ⌘[ would leave the canvas.
    const editor = page.locator('[data-canvas-editor]')
    const box = await editor.boundingBox()
    if (!box) throw new Error('no canvas box')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)

    // One chord at a time: a ⌘[ that did navigate would be undone by the ⌘]. The half second is
    // Electron's absence window for a navigation that must not happen, not a wait for state.
    await pressBracketChord(page, '[')
    await page.waitForTimeout(500)
    await expect(editor).toBeVisible()
    await pressBracketChord(page, ']')
    await page.waitForTimeout(500)
    await expect(editor).toBeVisible()

    // Control: the same chord with no widget focused does walk tab history, so the assertion
    // above proves Excalidraw kept the key.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await pressBracketChord(page, '[')
    await expect(editor).toBeHidden({ timeout: 10000 })
  })
})

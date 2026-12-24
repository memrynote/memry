// Canvas management: the sidebar folder tree, end to end. Ported from Electron's
// `canvas-management.e2e.ts` (#3517).
//
// One journey, in the order a user would take it: create a root-level folder, create a canvas
// inside it, rename it, duplicate it, drag the original out to the root, delete it with
// confirmation, reload, and assert the tree survived.
//
// Drag and drop is native HTML5, so the drag is dispatched as events carrying one shared
// `DataTransfer`, as Electron's spec did. Placement is asserted through `canvas_list` and
// `canvas_folder_list` rather than through row text: the folder of a canvas is the thing under
// test, and the store is where it actually lives.
import { setOpenPagesInNewTab } from '../../harness/app-helpers'
import {
  commitInlineName,
  expandCanvasSection,
  folderPaths,
  listCanvases,
  openVault,
  row,
  rowAction as openRowAction,
  sectionHeader
} from '../../harness/canvas'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

const CANVAS_DRAG_MIME = 'application/x-memry-canvas'

/** Electron's `rowAction` of this spec: the menu also has to close after the click. */
async function rowAction(page: Page, key: string, label: string | RegExp): Promise<void> {
  const menu = await openRowAction(page, key, label)
  await expect(menu).toHaveCount(0)
}

/**
 * A native HTML5 drag, dispatched rather than mimed.
 *
 * All four events share ONE DataTransfer, because the drop handler re-reads the payload from the
 * transfer it is finally handed; a fresh one per event would arrive empty and the drop would be
 * refused.
 */
async function dragRowOnto(page: Page, rowKey: string, targetSelector: string): Promise<void> {
  await page.evaluate(
    ({ key, target, mime }: { key: string; target: string; mime: string }) => {
      const source = document.querySelector(`[data-row-key="${key}"]`)
      const destination = document.querySelector(target)
      if (!source || !destination) throw new Error(`drag endpoints missing: ${key} → ${target}`)

      const transfer = new DataTransfer()
      const fire = (node: Element, type: string): void => {
        const event = new DragEvent(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'dataTransfer', { value: transfer })
        node.dispatchEvent(event)
      }

      fire(source, 'dragstart')
      // Proves the payload was written under our own MIME type; without it the drop below would
      // be a silent no-op and the test would still "pass".
      if (!transfer.types.includes(mime)) throw new Error('dragstart wrote no canvas payload')
      fire(destination, 'dragover')
      fire(destination, 'drop')
      fire(source, 'dragend')
    },
    { key: rowKey, target: targetSelector, mime: CANVAS_DRAG_MIME }
  )
}

// The journey boots the app twice (initial and the persistence reload) and drives a dozen
// dialogs in between; Electron gave the describe 300 s.
const TIMEOUT_MS = 300_000

test.describe('Canvas management — folders, placement and row actions', () => {
  test('folder → canvas → rename → duplicate → move to root → delete → reload', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    await expandCanvasSection(page)

    // ---------------------------------------------------------------- folder
    // Root-level folders have no parent row to right-click, so the section header's own button is
    // the only way to make the first one.
    const header = sectionHeader(page)
    await header.hover()
    await page.getByRole('button', { name: 'New canvas folder', exact: true }).click()
    // Created immediately under the default name, with its row already open for naming: there is
    // no dialog to fill in.
    await commitInlineName(page, 'folder:Untitled Folder', 'Folder name', 'Work')

    await expect(row(page, 'folder:Work')).toBeVisible()
    await expect.poll(async () => (await folderPaths(page)).length).toBe(1)

    // ---------------------------------------------------------------- canvas
    await rowAction(page, 'folder:Work', 'New canvas here')
    await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 30_000 })

    await expect.poll(async () => (await listCanvases(page)).length).toBe(1)
    const created = (await listCanvases(page))[0]
    expect(created.folder).toBe('Work')

    // Creating into a folder expands it, so the new row is on screen.
    const canvasKey = `canvas:${created.id}`
    await expect(row(page, canvasKey)).toBeVisible()

    // Harness departure from Electron: "New canvas here" also opens the new row's name field. The
    // blur that closes it elsewhere is ignored while the window lacks focus (isWindowBlur), and the
    // macOS runner runs several app instances, so at most one has focus. Left open, the field is
    // reused by Rename below and never refocused. Settle it first, as a user would.
    const autoOpened = row(page, canvasKey).getByLabel('Canvas name')
    if ((await autoOpened.count()) > 0) {
      await autoOpened.click()
      await autoOpened.press('Escape')
      await expect(autoOpened).toHaveCount(0)
    }

    // ---------------------------------------------------------------- rename
    await rowAction(page, canvasKey, 'Rename')
    await commitInlineName(page, canvasKey, 'Canvas name', 'Plan')
    await expect
      .poll(async () => (await listCanvases(page)).find((c) => c.id === created.id)?.title)
      .toBe('Plan')

    // A FOLDER rename goes the same way, from the row's own menu: the path the user actually
    // takes, and the one that has to survive the menu closing over the field it just opened.
    await rowAction(page, 'folder:Work', 'Rename')
    await commitInlineName(page, 'folder:Work', 'Folder name', 'Studio')
    await expect(row(page, 'folder:Studio')).toBeVisible()
    await expect.poll(() => folderPaths(page)).toEqual(['Studio'])

    // ------------------------------------------------------------- duplicate
    await rowAction(page, canvasKey, 'Duplicate')
    await expect.poll(async () => (await listCanvases(page)).length).toBe(2)

    const duplicate = (await listCanvases(page)).find((c) => c.id !== created.id)!
    expect(duplicate).toBeTruthy()
    // A duplicate lands beside its original, not at the root.
    expect(duplicate.folder).toBe('Studio')
    await expect(row(page, `canvas:${duplicate.id}`)).toBeVisible()

    // ---------------------------------------------------------- drag to root
    await dragRowOnto(page, canvasKey, '[data-testid="canvas-tree-root-drop"]')
    await expect
      .poll(async () => (await listCanvases(page)).find((c) => c.id === created.id)?.folder ?? null)
      .toBeNull()
    // The one that did not move stayed put.
    expect((await listCanvases(page)).find((c) => c.id === duplicate.id)!.folder).toBe('Studio')

    // ---------------------------------------------------------------- delete
    await rowAction(page, canvasKey, 'Delete')
    const confirm = page.getByRole('alertdialog')
    await expect(confirm.getByText(/Delete this canvas\?/)).toBeVisible()
    await expect(confirm.getByText(/"Plan"/)).toBeVisible()
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect.poll(async () => (await listCanvases(page)).length).toBe(1)
    await expect(row(page, canvasKey)).toHaveCount(0)

    // ---------------------------------------------------------------- reload
    await page.reload()
    await openVault(page)
    await expandCanvasSection(page)

    expect(await folderPaths(page)).toEqual(['Studio'])

    const survivors = await listCanvases(page)
    expect(survivors).toHaveLength(1)
    expect(survivors[0].id).toBe(duplicate.id)
    expect(survivors[0].folder).toBe('Studio')

    // The tree redraws from disk and db. Which folders were open is remembered across restarts,
    // so `Studio` comes back expanded and its one canvas is on screen without another click; the
    // deleted one is not.
    const folderRow = row(page, 'folder:Studio')
    const duplicateRow = row(page, `canvas:${duplicate.id}`)
    await expect(folderRow).toBeVisible()
    await expect(duplicateRow).toBeVisible()
    await expect(row(page, canvasKey)).toHaveCount(0)

    // And the folder still opens and closes.
    await folderRow.click()
    await expect(duplicateRow).toHaveCount(0)
    await folderRow.click()
    await expect(duplicateRow).toBeVisible()
  })

  // Deleting a canvas from the sidebar has to take its open tab with it: reported against
  // v2026-08-17, where the row vanished and the tab stayed, holding a live editor over a canvas
  // that no longer existed. Only an e2e can see this: nothing below this level proves the delete
  // actually reaches the tab strip through the real backend event.
  test('deleting a canvas closes its tab, and a folder delete closes them all', async ({
    page
  }) => {
    test.setTimeout(TIMEOUT_MS)
    await openVault(page)
    // Each create has to land in its own tab for the per-canvas close to be observable; tabs are
    // reused by default.
    await setOpenPagesInNewTab(page, true)
    await expandCanvasSection(page)

    // ---------------------------------------------------------------- set up
    const header = sectionHeader(page)
    await header.hover()
    await page.getByRole('button', { name: 'New canvas folder', exact: true }).click()
    await commitInlineName(page, 'folder:Untitled Folder', 'Folder name', 'Boards')

    // Two canvases in the folder, each opened in its own tab by the create. Counted rather than
    // named: a canvas rename does not rewrite its tab title, so both of these tabs read the same
    // thing and only the COUNT can tell them apart.
    const tabs = page.locator('[role="tab"]')
    const tabsBefore = await tabs.count()

    await rowAction(page, 'folder:Boards', 'New canvas here')
    await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await listCanvases(page)).length).toBe(1)
    const alpha = (await listCanvases(page))[0]

    await rowAction(page, 'folder:Boards', 'New canvas here')
    await expect(page.locator('[data-canvas-editor]')).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await listCanvases(page)).length).toBe(2)
    const beta = (await listCanvases(page)).find((c) => c.id !== alpha.id)!

    await expect(tabs).toHaveCount(tabsBefore + 2)

    // ------------------------------------------------------- one canvas gone
    await rowAction(page, `canvas:${alpha.id}`, 'Delete')
    const confirm = page.getByRole('alertdialog')
    await expect(confirm.getByText(/Delete this canvas\?/)).toBeVisible()
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()

    // Exactly one tab went: the close is keyed on the canvas that was deleted, not on "a canvas
    // was deleted".
    await expect(tabs).toHaveCount(tabsBefore + 1)
    await expect(row(page, `canvas:${alpha.id}`)).toHaveCount(0)
    await expect(row(page, `canvas:${beta.id}`)).toBeVisible()

    // ---------------------------------------------------- the folder cascade
    // The folder event carries a path, so the canvases it takes with it are announced one by one;
    // without that, this tab would survive its canvas.
    await rowAction(page, 'folder:Boards', 'Delete')
    const folderConfirm = page.getByRole('alertdialog')
    await expect(folderConfirm.getByText(/Delete this canvas folder\?/)).toBeVisible()
    await folderConfirm.getByRole('button', { name: 'Delete', exact: true }).click()

    await expect(tabs).toHaveCount(tabsBefore)
    await expect.poll(async () => (await listCanvases(page)).length).toBe(0)
  })
})

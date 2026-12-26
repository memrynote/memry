// Renaming a canvas folder from the row's own menu, in the real app. Ported from Electron's
// `canvas-folder-rename.e2e.ts` (#3517).
//
// Its own spec, deliberately narrow: the field opens from a menu that is still on screen
// animating out, and every part of that race (Radix restoring focus to the trigger, the field
// losing focus, the tree treating a blur as a commit) happens on timers and CSS animations that
// jsdom does not run. The renderer suite therefore cannot see this at all, and the broader
// canvas-management journey cannot reach it without opening a canvas editor.
// See components/sidebar/canvas-tree/canvas-row-name-input.
import {
  commitInlineName,
  expandCanvasSection,
  folderPaths,
  openVault,
  row,
  rowAction,
  sectionHeader
} from '../../harness/canvas'
import { test, expect } from '../../harness/test'

test.describe('Canvas folder rename', () => {
  test('renames on the row, from the row menu, and keeps the name', async ({ page }) => {
    test.setTimeout(180_000)
    await openVault(page)
    await expandCanvasSection(page)

    const header = sectionHeader(page)
    await header.hover()
    await page.getByRole('button', { name: 'New canvas folder', exact: true }).click()
    await commitInlineName(page, 'folder:Untitled Folder', 'Folder name', 'Work')
    await expect(row(page, 'folder:Work')).toBeVisible()

    await rowAction(page, 'folder:Work', 'Rename')
    await commitInlineName(page, 'folder:Work', 'Folder name', 'Studio')

    await expect(row(page, 'folder:Studio')).toBeVisible()
    await expect.poll(() => folderPaths(page)).toEqual(['Studio'])

    // The context menu is the other way in, and it restores focus its own way.
    await row(page, 'folder:Studio').click({ button: 'right' })
    const contextMenu = page.locator('[data-testid="canvas-tree-menu"]')
    await expect(contextMenu).toBeVisible()
    await contextMenu.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    await commitInlineName(page, 'folder:Studio', 'Folder name', 'Atelier')

    await expect(row(page, 'folder:Atelier')).toBeVisible()
    await expect.poll(() => folderPaths(page)).toEqual(['Atelier'])
  })
})

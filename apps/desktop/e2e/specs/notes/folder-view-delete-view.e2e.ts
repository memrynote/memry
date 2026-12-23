// Deleting a saved view from the folder view's switcher (`view-switcher.tsx`, the editor's
// Delete and its confirm dialog; `folder_view_delete_view`). The delete rewrites `.folder.md`
// whole, so a bad write would drop the view that stays, its columns, or the folder's own keys.
// Electron has the same switcher (apps/desktop/.../view-switcher.tsx:411) and no spec for it.
import {
  PROJECT_FOLDER,
  folderViews,
  openFolderView,
  readFolderConfig,
  seedProjectNotes,
  toggleColumn,
  writeFolderConfig
} from '../../harness/folder-view'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'

const FIRST = 'Status View'
const SECOND = 'Scratch View'
const FOLDER_KEYS = { icon: 'folder-kanban', formulas: { doubled: 'priority * 2' } }

/**
 * The project notes, and a `.folder.md` holding folder keys but no views: the first view made
 * replaces the implicit Default, so the two views made here are the only ones on disk.
 */
const test = base.extend<{ testVaultPath: string }>({
  testVaultPath: async ({ testVaultPath }, use) => {
    seedProjectNotes(testVaultPath)
    writeFolderConfig(testVaultPath, PROJECT_FOLDER, FOLDER_KEYS)
    await use(testVaultPath)
  }
})

const viewSwitcher = (page: Page, name: string) =>
  page.locator('header').getByRole('button', { name, exact: true })

/** The switcher's list rows: one "View actions" button per saved view. */
const viewActions = (page: Page) => page.getByRole('button', { name: 'View actions', exact: true })

/** Makes a view from the switcher showing `current` and names it `name`, as a user does. */
async function createView(page: Page, current: string, name: string): Promise<void> {
  await viewSwitcher(page, current).click()
  await page.getByRole('button', { name: 'New view', exact: true }).click()
  await page.getByPlaceholder('My Custom View').fill(name)
  await page.keyboard.press('Enter')
  await expect(viewSwitcher(page, name)).toBeVisible()
  await page.keyboard.press('Escape')
}

/** Opens the switcher and checks it lists `FIRST` alone. */
async function expectOnlyFirstListed(page: Page): Promise<void> {
  await viewSwitcher(page, FIRST).click()
  await expect(viewActions(page)).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'New view', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: SECOND, exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(viewActions(page)).toHaveCount(0)
}

test('deleting a saved view keeps the other view, its columns and the folder config', async ({
  page,
  testVaultPath
}) => {
  const names = () => folderViews(testVaultPath, PROJECT_FOLDER).map((view) => view.name)
  const firstColumns = () =>
    (
      folderViews(testVaultPath, PROJECT_FOLDER).find((view) => view.name === FIRST)?.columns ?? []
    ).map((column) => column.id)
  await openFolderView(page, PROJECT_FOLDER)

  await createView(page, 'Default', FIRST)
  await expect.poll(names).toEqual([FIRST])
  // The first view gets a column of its own, so the delete has columns to lose.
  await toggleColumn(page, 'status')
  await expect.poll(firstColumns).toContain('status')
  const keptColumns = firstColumns()

  await createView(page, FIRST, SECOND)
  await expect.poll(names).toEqual([FIRST, SECOND])

  // The second view is active; its row's actions open its editor, whose Delete asks first.
  await viewSwitcher(page, SECOND).click()
  await expect(viewActions(page)).toHaveCount(2)
  await viewActions(page).nth(1).click({ force: true })
  await expect(page.getByPlaceholder('My Custom View')).toHaveValue(SECOND)
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText(SECOND)
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(confirm).toHaveCount(0)

  // The active view falls back to the one left.
  await expect(viewSwitcher(page, FIRST)).toBeVisible()
  await expect(viewSwitcher(page, SECOND)).toHaveCount(0)
  await expectOnlyFirstListed(page)

  await expect.poll(names).toEqual([FIRST])
  expect(firstColumns()).toEqual(keptColumns)
  const config = readFolderConfig(testVaultPath, PROJECT_FOLDER) ?? {}
  expect(config.icon).toBe(FOLDER_KEYS.icon)
  expect(config.formulas).toEqual(FOLDER_KEYS.formulas)

  // A reload reads the folder back from disk: still the first view alone.
  await page.reload()
  await openFolderView(page, PROJECT_FOLDER)
  await expect(viewSwitcher(page, FIRST)).toBeVisible()
  await expectOnlyFirstListed(page)
  expect(names()).toEqual([FIRST])
  expect(firstColumns()).toEqual(keptColumns)
})

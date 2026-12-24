// Removing a bookmark from the two places a user does it: the open note's bookmark toggle
// (`note.toggleBookmark`, `useIsBookmarked().toggle` -> `bookmarks_toggle`) and the sidebar
// Bookmarks row's "Remove" action (`useBookmarks().removeBookmark` -> `bookmarks_delete`,
// use-bookmarks.ts). A removed bookmark leaves the sidebar section, the Home Bookmarks widget and
// `bookmarks_list`; the note it pointed at, and its body on disk, stay. Bookmarks live in
// `data.db`, so a reload proves the removal persisted. Electron has no spec for this; the hook is
// the same in `apps/desktop/src/renderer/src/hooks/use-bookmarks.ts`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { bootstrap, expect, test } from '../../harness/home-widgets'
import { createNote, expandSection, listedIds, NOTE_TITLE } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'

const T = { timeout: 15_000 }

const NOTES = [
  { title: 'Bookmark Remove Toggle', body: 'Body kept after the toggle removal.' },
  { title: 'Bookmark Remove Sidebar', body: 'Body kept after the sidebar removal.' },
  { title: 'Bookmark Remove Kept', body: 'Body of the bookmark that stays.' }
] as const
const [VIA_TOGGLE, VIA_SIDEBAR, KEPT] = NOTES

const sidebarRows = (page: Page) =>
  page.locator('#section-content-bookmarks [data-sidebar="menu-item"]')

const sidebarRow = (page: Page, title: string) => sidebarRows(page).filter({ hasText: title })

const widgetRows = (page: Page) =>
  page
    .locator('[data-testid="widget"][data-widget-type="bookmarks"]')
    .first()
    .locator('[data-testid="bookmark-item"]')

async function bookmarkedIds(page: Page): Promise<string[]> {
  const list = await invoke<{ bookmarks: Array<{ itemId: string }> }>(page, 'bookmarks_list', {
    input: {}
  })
  return list.bookmarks.map((b) => b.itemId).toSorted()
}

/** Lands on Home (the rail's Home button: opening a bookmark can replace the Home tab). */
async function gotoHome(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: 'Home' })
    .click()
  await expect(page.locator('[data-testid="home-page"]')).toBeVisible(T)
}

/** Only `keep` is left in the sidebar section, the Home widget and `bookmarks_list`. */
async function expectOnlyBookmarked(page: Page, keep: string, keepId: string): Promise<void> {
  await expandSection(page, 'bookmarks')
  await expect(sidebarRows(page)).toHaveCount(1, T)
  await expect(sidebarRow(page, keep)).toHaveCount(1)
  await gotoHome(page)
  await expect(widgetRows(page)).toHaveCount(1, T)
  await expect(widgetRows(page).first()).toHaveAttribute('data-item-id', keepId)
  expect(await bookmarkedIds(page)).toEqual([keepId])
}

test('removing bookmarks from the note toggle and the sidebar keeps the notes', async ({
  page,
  testVaultPath
}) => {
  await bootstrap(page)
  const ids: Record<string, string> = {}
  const paths: Record<string, string> = {}
  for (const note of NOTES) {
    const created = await createNote(page, { title: note.title, content: note.body })
    ids[note.title] = created.id
    paths[note.title] = created.path
    await invoke(page, 'bookmarks_toggle', { input: { itemType: 'note', itemId: created.id } })
  }
  const idOf = (title: string) => ids[title] ?? ''

  await page.reload()
  await bootstrap(page)
  await expandSection(page, 'bookmarks')
  await expect(sidebarRows(page)).toHaveCount(3, T)
  await gotoHome(page)
  await expect(widgetRows(page)).toHaveCount(3, T)

  // The note's own toggle: open it from its bookmark row, then click "Remove bookmark".
  await expandSection(page, 'bookmarks')
  await sidebarRow(page, VIA_TOGGLE.title).getByRole('button', { name: VIA_TOGGLE.title }).click()
  await expect(page.locator(NOTE_TITLE).first()).toHaveValue(VIA_TOGGLE.title, T)
  await page.getByRole('button', { name: 'Remove bookmark', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Add bookmark', exact: true })).toBeVisible(T)
  await expect(sidebarRow(page, VIA_TOGGLE.title)).toHaveCount(0, T)

  // The sidebar row's actions menu: "More options", then "Remove".
  await sidebarRow(page, VIA_SIDEBAR.title).getByRole('button', { name: 'More options' }).click()
  await page.getByRole('menuitem', { name: 'Remove', exact: true }).click()
  await expect(sidebarRow(page, VIA_SIDEBAR.title)).toHaveCount(0, T)

  await expectOnlyBookmarked(page, KEPT.title, idOf(KEPT.title))

  // The notes themselves stay, bodies included.
  const listed = await listedIds(page)
  for (const note of NOTES) {
    expect(listed).toContain(idOf(note.title))
    expect(readFileSync(join(testVaultPath, paths[note.title] ?? ''), 'utf8')).toContain(note.body)
  }

  await page.reload()
  await bootstrap(page)
  await expectOnlyBookmarked(page, KEPT.title, idOf(KEPT.title))
})

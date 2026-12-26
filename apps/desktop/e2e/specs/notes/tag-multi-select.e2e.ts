// Multi-tag (AND) selection on a tag's page (#2078), ported from Electron's
// `tag-multi-select.e2e.ts` (Step 30b, #3547): Ctrl/Cmd-clicking a second sidebar tag narrows the
// open tag page's table, which the folder view commands list, to the items carrying both tags,
// and clearing the selection restores the single-tag rows. A named saved search survives a
// restart and reopens the same AND filter.
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { ACTIVE_TAB, expandTagsSection, seedNote, unique, vaultOpen } from '../../harness/tags'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const rows = (page: Page) => page.getByRole('table').locator('tbody tr')

async function clickSidebarTag(page: Page, tag: string, additive = false): Promise<void> {
  const button = page.getByRole('button', { name: tag, exact: true }).first()
  await button.waitFor({ state: 'visible', timeout: 15_000 })
  await button.click(additive ? { modifiers: ['ControlOrMeta'] } : undefined)
}

test('Ctrl/Cmd-click ANDs a second tag, and clear-all restores the single tag', async ({
  page
}) => {
  await vaultOpen(page)
  const id = unique()
  const [tagA, tagB] = [`alpha${id}`, `beta${id}`]
  const [both, onlyA] = [`Both ${id}`, `Only alpha ${id}`]
  await seedNote(page, both, [tagA, tagB])
  await seedNote(page, onlyA, [tagA])
  await expandTagsSection(page)

  await clickSidebarTag(page, tagA)
  await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 })
  await expect(rows(page).filter({ hasText: both })).toHaveCount(1)
  await expect(rows(page).filter({ hasText: onlyA })).toHaveCount(1)

  await clickSidebarTag(page, tagB, true)
  // Still the same tag tab: the additive click does not navigate.
  const bar = page.getByTestId('tag-and-filter-bar')
  await expect(bar).toBeVisible({ timeout: 10_000 })
  await expect(bar).toContainText(tagB)
  await expect(rows(page).filter({ hasText: onlyA })).toHaveCount(0)
  await expect(rows(page).filter({ hasText: both })).toHaveCount(1)

  await page.getByTestId('tag-and-filter-clear').click()
  await expect(rows(page).filter({ hasText: onlyA })).toHaveCount(1)
  await expect(rows(page).filter({ hasText: both })).toHaveCount(1)
})

// Electron's restart case (`tests/e2e/tag-multi-select.e2e.ts:106`) relaunches on a fresh
// profile, so no tab comes back and a plain click on the first tag opens it unfiltered. `restart`
// keeps the profile, and the tab session may bring the first tag's tab back with its AND
// selection, so after the restart the saved search is opened from the second tag's page: the
// first tag's tab it opens shows the AND rows only if the saved search carried them.
test('a saved multi-tag search reopens the same AND filter after a restart', async ({
  app,
  page
}) => {
  await vaultOpen(page)
  const id = unique()
  const [tagA, tagB] = [`alpha${id}`, `beta${id}`]
  const [both, onlyA] = [`Both ${id}`, `Only alpha ${id}`]
  const searchName = `Saved ${id}`
  await seedNote(page, both, [tagA, tagB])
  await seedNote(page, onlyA, [tagA])
  await expandTagsSection(page)

  await clickSidebarTag(page, tagA)
  await expect(page.getByRole('table')).toBeVisible({ timeout: 15_000 })
  await clickSidebarTag(page, tagB, true)
  await expect(page.getByTestId('tag-and-filter-bar')).toBeVisible({ timeout: 10_000 })

  await page.getByTestId('tag-and-filter-save').click()
  await page.getByTestId('tag-and-filter-save-name').fill(searchName)
  await page.getByTestId('tag-and-filter-save-confirm').click()
  await expect(page.getByTestId('tag-and-filter-saved-menu')).toBeVisible({ timeout: 10_000 })
  // The menu shows the optimistic list; the quit must not race the write behind it.
  await expect
    .poll(
      async () => {
        const stored = await invoke<{ searches: { name: string }[] } | null>(
          page,
          'settings_get_local',
          {
            key: 'tagSearches'
          }
        )
        return stored?.searches.map((search) => search.name) ?? []
      },
      { timeout: 10_000 }
    )
    .toContain(searchName)

  await restart(app)
  await vaultOpen(page)
  await expandTagsSection(page)

  // A plain click: the second tag's page opens unfiltered, with no AND selection of its own.
  await clickSidebarTag(page, tagB)
  await expect(page.locator(ACTIVE_TAB).first()).toContainText(tagB, { timeout: 10_000 })
  await expect(rows(page).filter({ hasText: both })).toHaveCount(1, { timeout: 15_000 })

  await page.getByTestId('tag-and-filter-saved-menu').click()
  await page.getByRole('menuitem', { name: new RegExp(searchName) }).click()

  await expect(page.locator(ACTIVE_TAB).first()).toContainText(tagA, { timeout: 10_000 })
  await expect(page.getByTestId('tag-and-filter-bar')).toContainText(tagB)
  // The shared row first, so the absence check reads the loaded table.
  await expect(rows(page).filter({ hasText: both })).toHaveCount(1, { timeout: 15_000 })
  await expect(rows(page).filter({ hasText: onlyA })).toHaveCount(0)
})

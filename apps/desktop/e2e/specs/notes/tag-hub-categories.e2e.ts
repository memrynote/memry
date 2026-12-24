// The tag hub's category management and views in the running app (#3517 E2E-TAG-HUB-CATEGORIES).
// tag-categories and tag-creation-entry-point drive "New category" and "New tag"; this drives a
// category's More menu (rename, where Enter commits and Escape cancels, and delete through its
// dialog, which leaves the tags and the notes alone), the A-Z view and the search box. Dragging
// between categories is its own pointer-drag spec. Electron has the same UI
// (apps/desktop/src/renderer/src/components/tags-hub/category-block.tsx:266,273,
// pages/tags-hub.tsx:466,492) and no e2e for it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Page } from '../../harness/pw-compat/page'
import { listedTags, openTagHub, unique, vaultOpen } from '../../harness/tags'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface CreatedNote {
  id: string
  path: string
}

interface Category {
  id: string
  name: string
}

const categories = (page: Page) => invoke<Category[]>(page, 'tags_list_categories')

/** A category's block: its text starts with its name, the drag handle having none. */
const block = (page: Page, name: string) =>
  page.locator('section').filter({ hasText: new RegExp(`^${name}\\d`) })

/** A chip in the hub's Uncategorized block; its `title` is `${tag} (${count})`, which the
 * sidebar's tag rows carry too. */
const uncategorized = (page: Page, tag: string) =>
  block(page, 'Uncategorized').locator(`button[title^="${tag} ("]`)

/** Each tag's name and note count; the category it sits in is left out. */
const counts = async (page: Page) =>
  (await listedTags(page))
    .map(({ name, count }) => ({ name, count }))
    .toSorted((a, b) => a.name.localeCompare(b.name))

async function seed(page: Page): Promise<{ tags: [string, string]; notes: CreatedNote[] }> {
  await vaultOpen(page)
  const id = unique()
  const tags: [string, string] = [`zeta${id}`, `alpha${id}`]
  const notes: CreatedNote[] = []
  for (const tag of tags) {
    notes.push(
      await invoke<CreatedNote>(page, 'notes_create', {
        input: { title: `Hub ${tag}`, content: 'Note body', tags: [tag] }
      })
    )
  }
  return { tags, notes }
}

async function createCategory(page: Page, name: string): Promise<Category> {
  await openTagHub(page, /new category/i)
  await page.getByRole('button', { name: /new category/i }).click()
  await page.getByRole('textbox', { name: 'Category name' }).fill(name)
  await page.keyboard.press('Enter')
  await expect(block(page, name)).toBeVisible({ timeout: 10_000 })
  await expect.poll(async () => (await categories(page)).some((c) => c.name === name)).toBe(true)
  const made = (await categories(page)).find((c) => c.name === name)
  if (!made) throw new Error(`category ${name} is not listed`)
  return made
}

async function openCategoryMenu(page: Page, name: string, item: string): Promise<void> {
  // The More button shows on hover, and is in the layout either way.
  await block(page, name).getByRole('heading', { name, exact: true }).hover()
  await block(page, name).getByRole('button', { name: 'Category options' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

test('a category renames from its menu: Enter commits and Escape cancels', async ({ page }) => {
  await seed(page)
  const name = `Projects ${unique()}`
  const renamed = `Areas ${unique()}`
  const category = await createCategory(page, name)
  const renameInput = page.locator('section input.w-48')

  await openCategoryMenu(page, name, 'Rename category')
  await expect(renameInput).toBeFocused()
  await renameInput.fill('Discarded')
  await renameInput.press('Escape')
  await expect(renameInput).toHaveCount(0)
  await expect(block(page, name)).toBeVisible()
  expect((await categories(page)).find((c) => c.id === category.id)?.name).toBe(name)

  await openCategoryMenu(page, name, 'Rename category')
  await expect(renameInput).toBeFocused()
  await renameInput.fill(renamed)
  await renameInput.press('Enter')
  await expect(block(page, renamed)).toBeVisible({ timeout: 10_000 })
  await expect(block(page, name)).toHaveCount(0)
  await expect
    .poll(async () => (await categories(page)).find((c) => c.id === category.id)?.name)
    .toBe(renamed)
  expect((await categories(page)).some((c) => c.name === name || c.name === 'Discarded')).toBe(
    false
  )
})

test('deleting a category keeps its tags and notes, and a restart keeps it gone', async ({
  app,
  page,
  testVaultPath
}) => {
  const { tags, notes } = await seed(page)
  const name = `Delete me ${unique()}`
  const category = await createCategory(page, name)
  // Put a seeded tag in the category, as the hub's own "New tag" in a category does.
  await invoke(page, 'tags_reorder', {
    input: { tags: [{ tag: tags[0], categoryId: category.id, sortOrder: 0 }] }
  })
  await expect(block(page, name).locator(`button[title^="${tags[0]} ("]`)).toBeVisible({
    timeout: 10_000
  })

  const countsBefore = await counts(page)
  const files = notes.map((note) => join(testVaultPath, note.path))
  const bytesBefore = files.map((file) => readFileSync(file, 'utf8'))

  await openCategoryMenu(page, name, 'Delete category')
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText(`Delete ${name}?`)
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(block(page, name)).toHaveCount(0, { timeout: 10_000 })
  await expect
    .poll(async () => (await categories(page)).some((c) => c.id === category.id))
    .toBe(false)
  // The tag moved to Uncategorized; its count and the notes' files are unchanged.
  await expect(block(page, 'Uncategorized').locator(`button[title="${tags[0]} (1)"]`)).toBeVisible()
  expect(await counts(page)).toEqual(countsBefore)
  expect(files.map((file) => readFileSync(file, 'utf8'))).toEqual(bytesBefore)

  await restart(app)
  await vaultOpen(page)
  expect((await categories(page)).some((c) => c.id === category.id)).toBe(false)
  expect(await counts(page)).toEqual(countsBefore)
  await openTagHub(page, /new category/i)
  await expect(uncategorized(page, tags[0])).toBeVisible({ timeout: 15_000 })
  await expect(block(page, name)).toHaveCount(0)
})

test('the A-Z view lists every tag in order, and search filters to a match', async ({ page }) => {
  const { tags } = await seed(page)
  const [zeta, alpha] = tags
  const name = `Heading ${unique()}`
  await createCategory(page, name)

  await page.getByRole('radio', { name: 'A–Z' }).click()
  const azList = page.locator('section').filter({ hasText: /^All tags\d/ })
  await expect(azList).toBeVisible()
  await expect(block(page, name)).toHaveCount(0)
  await expect(block(page, 'Uncategorized')).toHaveCount(0)

  const chips = azList.locator('button[title]')
  await expect(chips.filter({ hasText: alpha })).toHaveCount(1)
  const listed: string[] = []
  for (let i = 0; i < (await chips.count()); i++) {
    const title = (await chips.nth(i).getAttribute('title')) ?? ''
    listed.push(title.replace(/ \(\d+\)$/, ''))
  }
  const vaultTags = (await listedTags(page)).map((tag) => tag.name)
  expect(listed.toSorted()).toEqual(vaultTags.toSorted())
  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true })
  for (let i = 1; i < listed.length; i++) {
    expect(collator.compare(listed[i - 1], listed[i])).toBeLessThanOrEqual(0)
  }
  expect(listed.indexOf(alpha)).toBeLessThan(listed.indexOf(zeta))

  await page.getByRole('radio', { name: 'Categories' }).click()
  await expect(block(page, name)).toBeVisible()
  await expect(azList).toHaveCount(0)

  const search = page.getByRole('textbox', { name: 'Search categories and tags' })
  await search.fill(alpha)
  await expect(uncategorized(page, alpha)).toBeVisible()
  await expect(uncategorized(page, zeta)).toHaveCount(0)
  await search.fill(`nomatch${unique()}`)
  await expect(page.getByText('No categories or tags match your search')).toBeVisible()
  await expect(uncategorized(page, alpha)).toHaveCount(0)
})

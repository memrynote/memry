import {
  DEFAULT_VIEW,
  openFolderView,
  tableRow,
  writeFolderConfig,
  writeNoteFile
} from '../../harness/folder-view'
import { test as base, expect } from '../../harness/test'

const FOLDER = 'notes/Empty Filters'
const EMPTY = {
  Missing: {},
  Null: { reviewText: null },
  Blank: { reviewText: '' },
  Whitespace: { reviewText: '   ' },
  'Empty List': { tags: [] }
}
const PRESENT = {
  Zero: { reviewCount: 0 },
  False: { reviewFlag: false },
  'Filled List': { tags: ['work'] },
  Text: { reviewText: 'Active' }
}
const NOTES = Object.entries({ ...EMPTY, ...PRESENT })
const FIELDS = ['reviewText', 'tags', 'reviewCount', 'reviewFlag']
const VIEWS = [
  {
    name: 'Empty review',
    filters: { and: FIELDS.map((field) => `${field} == ""`) },
    titles: Object.keys(EMPTY)
  },
  {
    name: 'Present review',
    filters: { or: FIELDS.map((field) => `${field} != ""`) },
    titles: Object.keys(PRESENT)
  },
  { name: 'Active review', filters: 'reviewText == "active"', titles: ['Text'] },
  {
    name: 'Other review',
    filters: 'reviewText != "active"',
    titles: [...Object.keys(EMPTY), 'Zero', 'False', 'Filled List']
  }
]

const test = base.extend<{ testVaultPath: string }>({
  testVaultPath: async ({ testVaultPath }, use) => {
    for (const [title, properties] of NOTES) {
      writeNoteFile(testVaultPath, FOLDER, `${title}.md`, properties, `# ${title}`)
    }
    writeFolderConfig(testVaultPath, FOLDER, {
      views: [
        DEFAULT_VIEW,
        ...VIEWS.map(({ name, filters }) => ({ ...DEFAULT_VIEW, default: false, name, filters }))
      ]
    })
    await use(testVaultPath)
  }
})

test('saved folder views treat empty-string comparisons as empty checks', async ({ page }) => {
  await openFolderView(page, FOLDER)
  const rows = page.getByRole('table').locator('tbody tr')
  await expect(rows).toHaveCount(NOTES.length)

  let currentView = DEFAULT_VIEW.name
  for (const { name, titles } of VIEWS) {
    await page.locator('header').getByRole('button', { name: currentView, exact: true }).click()
    await page.getByRole('button', { name, exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('header').getByRole('button', { name, exact: true })).toBeVisible()
    await expect(rows).toHaveCount(titles.length)
    for (const title of titles) await expect(tableRow(page, title)).toBeVisible()
    currentView = name
  }
})

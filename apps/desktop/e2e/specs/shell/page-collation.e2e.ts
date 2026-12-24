// The page's default collation is ICU root, as in Electron, whatever the session locale (#7357).
// The sidebar's name sorts (`notes-tree-sort.ts`) and every other `localeCompare` use it. The
// golden is Electron's `compareNotes` order of the latin group. The Linux leg runs under
// `LANG=C.UTF-8`, where WebKitGTK's default was ICU's code point POSIX collation.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { test, expect } from '../../harness/test'

interface TreeOrderGroup {
  names: string[]
  order: { 'name-asc': string[] }
}

const TREE_ORDER = fileURLToPath(
  new URL(
    '../../../../../crates/memry-core/src/domain/task_filter/tree_order.json',
    import.meta.url
  )
)

test('the page sorts names like Electron under any session locale', async ({ page }) => {
  const fixture = JSON.parse(readFileSync(TREE_ORDER, 'utf8')) as {
    groups: Record<string, TreeOrderGroup>
  }
  const latin = fixture.groups.latin
  const sorted = await page.evaluate(
    (names: string[]) => names.toSorted((a, b) => a.localeCompare(b)),
    latin.names
  )
  expect(sorted).toEqual(latin.order['name-asc'])
  expect(await page.evaluate(() => navigator.language)).not.toBe('C')
})

// A task dragged above another keeps its place after a restart (Step 21, #3538; a Tauri-only
// case after Electron's T541 drags, `apps/desktop/tests/e2e/tasks.e2e.ts:460`). The drop writes
// the order twice: `use-task-order.ts` keeps it in localStorage and `queueTaskReorder` stores
// `tasks_reorder` positions in the database. The spec drops the localStorage copy before the
// restart, so the order shown after it can only come from the stored positions.
import { createTask, navigateTo, SELECTORS, showAllTasksScope } from '../../harness/app-helpers'
import { PointerDrag } from '../../harness/pointer-drag'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, testOnTasksView as test } from './task-specs'

const TIMEOUT = { timeout: 30_000 }

const taskRow = (page: Page, title: string): Locator =>
  page.locator(SELECTORS.taskItem).filter({ hasText: title }).first()

/** The listed titles among `titles`, top to bottom. */
async function shownOrder(page: Page, titles: string[]): Promise<string[]> {
  const labels = await page
    .locator(SELECTORS.taskItem)
    .evaluateAll((nodes: Element[]) => nodes.map((node) => node.getAttribute('aria-label') || ''))
  return labels.flatMap((label) => titles.filter((title) => label.includes(title)))
}

/** `titles` by their stored `position`, lowest first. */
async function storedOrder(page: Page, titles: string[]): Promise<string[]> {
  const { tasks } = await invoke<{ tasks: { title: string; position: number }[] }>(
    page,
    'tasks_list',
    { input: { includeCompleted: true, includeArchived: true } }
  )
  return tasks
    .filter((task) => titles.includes(task.title))
    .toSorted((a, b) => a.position - b.position)
    .map((task) => task.title)
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('Missing task row geometry')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Removes every stored task order (each vault's key and the legacy one); returns their keys. */
const dropLocalTaskOrders = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const keys = Object.keys(window.localStorage).filter((key) => key.includes('task-orders'))
    for (const key of keys) window.localStorage.removeItem(key)
    return keys
  })

async function openAllTasks(page: Page): Promise<void> {
  await navigateTo(page, 'tasks')
  await page.getByRole('combobox', { name: 'Task views' }).waitFor({ state: 'visible' })
  await showAllTasksScope(page)
}

test('a task dragged above another keeps its place after a restart', async ({ app, page }) => {
  test.setTimeout(180_000)
  const stamp = Date.now()
  const titles = [`Reorder Persist A ${stamp}`, `Reorder Persist B ${stamp}`]

  await showAllTasksScope(page)
  for (const title of titles) {
    await createTask(page, title)
    await expect(taskRow(page, title)).toBeVisible()
  }
  await expect.poll(async () => (await shownOrder(page, titles)).length, TIMEOUT).toBe(2)
  const [upper, lower] = await shownOrder(page, titles)

  // The lower row dropped on the upper row's top edge lands before it (`overTaskEdge` 'before').
  await taskRow(page, lower).hover()
  const drag = await PointerDrag.press(page, await center(taskRow(page, lower)))
  const targetBox = await taskRow(page, upper).boundingBox()
  if (!targetBox) throw new Error('Missing drop target geometry')
  await drag.glide(
    { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height * 0.2 },
    14
  )
  await drag.release()

  const moved = [lower, upper]
  await expect.poll(() => shownOrder(page, titles), TIMEOUT).toEqual(moved)
  await expect.poll(() => storedOrder(page, titles), TIMEOUT).toEqual(moved)
  expect(await dropLocalTaskOrders(page)).not.toHaveLength(0)

  await restart(app)
  await ready(page)
  await openAllTasks(page)
  await expect(taskRow(page, upper)).toBeVisible(TIMEOUT)
  await expect.poll(() => shownOrder(page, titles), TIMEOUT).toEqual(moved)
  expect(await storedOrder(page, titles)).toEqual(moved)
})

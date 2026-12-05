// Every block type the editor renders is marquee-selectable, ported from Electron's
// `marquee-selection-block-types.e2e.ts` (Step 14k, #3531). A `taskBlock` declares
// `content: 'none'`, and the old marquee went through BlockNote's TextSelection, which throws for
// such a block and cleared the highlight on release. The marquee now keeps its own block state and
// deletes through `editor.removeBlocks`.
//
// The highlight and Backspace rows name task ids no task row holds, since the marquee reads the
// block, not the row. The Tab and Shift+Tab rows write a task's parent through `tasks_update`, so
// their blocks name real task rows.
import { openNewNote, setBlocks } from '../../harness/editor'
import {
  blockCount,
  highlightCount,
  marqueeAcross,
  pressWithModifiers
} from '../../harness/marquee'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb } from '../tasks/task-specs'

const TASK_BLOCK = '[data-content-type="taskBlock"]'

const label = (name: string): string => `${name} ${Date.now().toString(36)}`

const taskBlock = (title: string) => ({
  type: 'taskBlock',
  props: { taskId: `e2e-${title.replaceAll(' ', '-')}`, title, checked: false, parentTaskId: '' }
})

async function openWith(page: Page, name: string, blocks: unknown[]): Promise<number> {
  await vaultOpen(page)
  await openNewNote(page, label(name), 'seed')
  await setBlocks(page, blocks)
  await expect.poll(() => blockCount(page)).toBeGreaterThan(blocks.length - 1)
  // Task blocks settle their layout after they mount; a drag over a re-render highlights nothing.
  await page.waitForTimeout(500)
  return blockCount(page)
}

const fewer = async (page: Page, than: number): Promise<void> =>
  expect.poll(async () => (await blockCount(page)) < than).toBe(true)

test('a single task block highlights and Backspace deletes it', async ({ page }) => {
  await openWith(page, 'Marquee Single TaskBlock', [taskBlock('Single marquee task')])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(1)

  await marqueeAcross(page, 0, 0)
  await expect(page.locator('.marquee-block-highlight')).toHaveCount(1)

  // Asserted on the task block, not the count: a document never goes empty, so removing its only
  // block leaves one empty paragraph.
  await page.keyboard.press('Backspace')
  await expect(page.locator(TASK_BLOCK)).toHaveCount(0)
})

test('adjacent task blocks keep their highlight and Backspace deletes them', async ({ page }) => {
  const start = await openWith(page, 'Marquee Multi TaskBlocks', [
    taskBlock('Multi task 1'),
    taskBlock('Multi task 2'),
    taskBlock('Multi task 3')
  ])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(3)

  await marqueeAcross(page, 0, 2)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(3)

  await page.keyboard.press('Backspace')
  await fewer(page, start)
})

test('a paragraph, task block, heading and paragraph are one selection', async ({ page }) => {
  const start = await openWith(page, 'Marquee Mixed', [
    { type: 'paragraph', content: 'Para before' },
    taskBlock('Mixed marquee task'),
    { type: 'heading', props: { level: 1 }, content: 'Heading in middle' },
    { type: 'paragraph', content: 'Para after' }
  ])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(1)

  await marqueeAcross(page, 0, 3)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(4)

  await page.keyboard.press('Backspace')
  await fewer(page, start)
})

test('callout blocks keep their highlight after release', async ({ page }) => {
  await openWith(page, 'Marquee Callout', [
    { type: 'callout', props: { type: 'info' }, content: 'Callout one' },
    { type: 'callout', props: { type: 'warning' }, content: 'Callout two' }
  ])
  await expect(page.locator('[data-content-type="callout"]')).toHaveCount(2)

  await marqueeAcross(page, 0, 1)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(2)
})

test('a code block highlights and Backspace removes it', async ({ page }) => {
  const start = await openWith(page, 'Marquee Code', [
    { type: 'codeBlock', props: { language: 'javascript' }, content: 'const foo = 1' }
  ])
  await expect(page.locator('[data-content-type="codeBlock"]')).toHaveCount(1)

  await marqueeAcross(page, 0, 0)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(1)

  await page.keyboard.press('Backspace')
  await expect(page.locator('[data-content-type="codeBlock"]')).toHaveCount(0)
  expect(await blockCount(page)).toBeLessThanOrEqual(start)
})

test('bullet items keep their highlight and Backspace deletes them', async ({ page }) => {
  const start = await openWith(page, 'Marquee Bullets', [
    { type: 'bulletListItem', content: 'Bullet one' },
    { type: 'bulletListItem', content: 'Bullet two' },
    { type: 'bulletListItem', content: 'Bullet three' }
  ])
  await expect(page.locator('[data-content-type="bulletListItem"]')).toHaveCount(3)

  await marqueeAcross(page, 0, 2)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(3)

  await page.keyboard.press('Backspace')
  await fewer(page, start)
})

test('the highlight is still there 200 ms after release', async ({ page }) => {
  await openWith(page, 'Marquee Persistence', [
    { type: 'paragraph', content: 'Para before' },
    taskBlock('Persistence task'),
    { type: 'paragraph', content: 'Para after' }
  ])

  await marqueeAcross(page, 0, 2)
  // Past the release's finalize tick: the stable state, not the mid-drag one.
  await page.waitForTimeout(200)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(3)
})

// Electron's rows 8 to 12: Tab and Shift+Tab move task blocks through their own hierarchy, the
// `parentTaskId` prop and the row's `parentId`, not through BlockNote's nestBlock.

const realTask = (taskId: string, title: string, parentTaskId = '', children?: unknown[]) => ({
  type: 'taskBlock',
  props: { taskId, title, checked: false, parentTaskId },
  ...(children ? { children } : {})
})

/** The `parentTaskId` prop of the task block holding `taskId`, at any depth; '' when absent. */
const blockParent = (page: Page, taskId: string): Promise<string> =>
  page.evaluate((id: string) => {
    interface Block {
      type: string
      props?: { taskId?: string; parentTaskId?: string }
      children?: Block[]
    }
    const editor = (window as unknown as { __memryActiveEditor?: { document: Block[] } })
      .__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')
    const find = (blocks: Block[]): string | null => {
      for (const block of blocks) {
        if (block.type === 'taskBlock' && block.props?.taskId === id) {
          return block.props.parentTaskId ?? ''
        }
        const nested = find(block.children ?? [])
        if (nested !== null) return nested
      }
      return null
    }
    return find(editor.document) ?? ''
  }, taskId)

const rowParent = async (page: Page, id: string): Promise<string | null> =>
  (await invoke<{ parentId: string | null } | null>(page, 'tasks_get', { id }))?.parentId ?? null

/**
 * Records the editor's crash and schema errors, as Electron's console listener did: the page's own
 * `console.error` is patched, since WebDriver does not stream the console.
 */
const recordEditorErrors = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const target = window as unknown as { __marqueeEditorErrors: string[] }
    target.__marqueeEditorErrors = []
    const original = console.error.bind(console)
    console.error = (...args: unknown[]) => {
      const text = args.map(String).join(' ')
      if (text.includes('Block type does not match') || text.includes('Editor crash')) {
        target.__marqueeEditorErrors.push(text)
      }
      original(...args)
    }
  })

const editorErrors = (page: Page): Promise<string[]> =>
  page.evaluate(
    () => (window as unknown as { __marqueeEditorErrors?: string[] }).__marqueeEditorErrors ?? []
  )

/**
 * Counts `tasks_update` requests from here on. Electron wrapped `window.api.tasks.update`; here the
 * command leaves the page as a `fetch` of the `ipc` protocol, named by the URL's last segment.
 * `__TAURI_INTERNALS__.invoke` is read-only, so the spy sits on `fetch`.
 */
const recordTaskUpdates = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const target = window as unknown as { __marqueeTaskUpdates: number }
    target.__marqueeTaskUpdates = 0
    const realFetch = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      const ipc = url.startsWith('ipc://') || url.includes('ipc.localhost')
      if (ipc && url.split('/').pop() === 'tasks_update') target.__marqueeTaskUpdates += 1
      return realFetch(input, init)
    }
  })

const taskUpdates = (page: Page): Promise<number> =>
  page.evaluate(
    () => (window as unknown as { __marqueeTaskUpdates?: number }).__marqueeTaskUpdates ?? 0
  )

test('Tab indents marquee-selected task blocks under the previous task', async ({ page }) => {
  await vaultOpen(page)
  const id1 = await createTaskInDb(page, 'Tab task 1')
  const id2 = await createTaskInDb(page, 'Tab task 2')
  const id3 = await createTaskInDb(page, 'Tab task 3')
  await openWith(page, 'Marquee Tab TaskBlock', [
    realTask(id1, 'Tab task 1'),
    realTask(id2, 'Tab task 2'),
    realTask(id3, 'Tab task 3')
  ])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(3)
  await recordEditorErrors(page)
  await recordTaskUpdates(page)

  // Task 1 stays as the parent.
  await marqueeAcross(page, 1, 2)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(2)

  await page.keyboard.press('Tab')
  await expect.poll(() => blockParent(page, id2)).toBe(id1)
  expect(await blockParent(page, id3)).toBe(id1)
  await expect.poll(() => rowParent(page, id2)).toBe(id1)
  await expect.poll(() => rowParent(page, id3)).toBe(id1)
  // One write per moved task: the spy the no-write rows below rely on sees these.
  expect(await taskUpdates(page)).toBeGreaterThanOrEqual(2)
  // Nested task blocks still render, and the highlight follows the moved blocks.
  await expect(page.locator(TASK_BLOCK)).toHaveCount(3)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(2)

  await pressWithModifiers(page, 'Tab', { shift: true })
  await expect.poll(() => blockParent(page, id2)).toBe('')
  expect(await blockParent(page, id3)).toBe('')
  await expect.poll(() => rowParent(page, id2)).toBeNull()
  await expect.poll(() => rowParent(page, id3)).toBeNull()
  await expect(page.locator(TASK_BLOCK)).toHaveCount(3)
  expect(await editorErrors(page)).toEqual([])
})

test('Tab on a task block and a bullet indents each through its own path', async ({ page }) => {
  // [anchor bullet, bullet, anchor task, task], marquee over the last three. The bullet nests under
  // the anchor bullet through BlockNote, the anchor task has no task before it and stays, and the
  // last task nests under the anchor task. A bullet right after a task would nest into the task.
  await vaultOpen(page)
  const anchorId = await createTaskInDb(page, 'Anchor task')
  const indentId = await createTaskInDb(page, 'Will indent task')
  await openWith(page, 'Marquee Tab Mixed', [
    { type: 'bulletListItem', content: 'anchor bullet' },
    { type: 'bulletListItem', content: 'will indent bullet' },
    realTask(anchorId, 'Anchor task'),
    realTask(indentId, 'Will indent task')
  ])
  await recordEditorErrors(page)

  await marqueeAcross(page, 1, 3)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(3)

  await page.keyboard.press('Tab')
  await expect.poll(() => blockParent(page, indentId)).toBe(anchorId)
  await expect.poll(() => rowParent(page, indentId)).toBe(anchorId)
  expect(await blockParent(page, anchorId)).toBe('')

  // The second bullet in DOM order sits under two block groups once nested.
  const bulletDepth = () =>
    page.evaluate(() => {
      const bullet = document.querySelectorAll(
        '.bn-container [data-content-type="bulletListItem"]'
      )[1]
      const block = bullet?.closest('.bn-block[data-id]')
      if (!block) return -1
      let depth = 0
      for (
        let cursor = block.parentElement;
        cursor && !cursor.classList.contains('bn-container');
        cursor = cursor.parentElement
      ) {
        if (cursor.classList.contains('bn-block-group')) depth += 1
      }
      return depth
    })
  await expect.poll(bulletDepth).toBeGreaterThanOrEqual(2)
  expect(await editorErrors(page)).toEqual([])
})

test('Shift+Tab lifts marquee-selected subtasks back to the top level', async ({ page }) => {
  await vaultOpen(page)
  const parentId = await createTaskInDb(page, 'Parent task')
  const child1 = await createTaskInDb(page, 'Child task 1')
  const child2 = await createTaskInDb(page, 'Child task 2')
  // Children nested in the tree with no `parentTaskId`: the editor's change scan names the parent
  // on the blocks and the rows, as Electron's seed relies on.
  await openWith(page, 'Marquee Outdent Subtasks', [
    realTask(parentId, 'Parent task', '', [
      realTask(child1, 'Child task 1'),
      realTask(child2, 'Child task 2')
    ])
  ])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(3)
  for (const child of [child1, child2]) {
    await expect.poll(() => blockParent(page, child)).toBe(parentId)
    await expect.poll(() => rowParent(page, child)).toBe(parentId)
  }
  await recordEditorErrors(page)

  await marqueeAcross(page, 1, 2)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(2)

  await pressWithModifiers(page, 'Tab', { shift: true })
  for (const child of [child1, child2]) {
    await expect.poll(() => blockParent(page, child)).toBe('')
    await expect.poll(() => rowParent(page, child)).toBeNull()
  }
  await expect(page.locator(TASK_BLOCK)).toHaveCount(3)
  expect(await editorErrors(page)).toEqual([])
})

test('Tab on an already nested subtask writes nothing', async ({ page }) => {
  // Tasks nest one level, so Tab on a subtask is a no-op, as the single-task Tab handler's is.
  await vaultOpen(page)
  const parentId = await createTaskInDb(page, 'P')
  const childId = await createTaskInDb(page, 'C')
  await openWith(page, 'Marquee Tab AlreadyNested', [
    realTask(parentId, 'P', '', [realTask(childId, 'C')])
  ])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(2)
  await expect.poll(() => blockParent(page, childId)).toBe(parentId)
  await expect.poll(() => rowParent(page, childId)).toBe(parentId)
  await recordEditorErrors(page)
  await recordTaskUpdates(page)

  await marqueeAcross(page, 1, 1)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(1)
  await page.keyboard.press('Tab')
  // Long enough for a write the Tab would fire; the Tab row shows the spy sees one.
  await page.waitForTimeout(400)

  expect(await taskUpdates(page)).toBe(0)
  expect(await blockParent(page, childId)).toBe(parentId)
  expect(await rowParent(page, childId)).toBe(parentId)
  expect(await editorErrors(page)).toEqual([])
})

test('Tab on a first task with no task before it writes nothing', async ({ page }) => {
  await vaultOpen(page)
  const onlyId = await createTaskInDb(page, 'Only task')
  await openWith(page, 'Marquee Tab FirstTask', [realTask(onlyId, 'Only task')])
  await expect(page.locator(TASK_BLOCK)).toHaveCount(1)
  await recordEditorErrors(page)
  await recordTaskUpdates(page)

  await marqueeAcross(page, 0, 0)
  expect(await highlightCount(page)).toBeGreaterThanOrEqual(1)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(400)

  expect(await taskUpdates(page)).toBe(0)
  expect(await blockParent(page, onlyId)).toBe('')
  expect(await rowParent(page, onlyId)).toBeNull()
  expect(await editorErrors(page)).toEqual([])
})

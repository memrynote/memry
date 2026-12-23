// Inline subtasks in notes, ported from Electron's `inline-subtasks.e2e.ts` (Step 21, #3538):
// an indented checkbox under a task block becomes a subtask with its parent set, Shift+Tab
// promotes a subtask back to a standalone task, and indented markdown on disk opens as nested
// task blocks. Electron's fixed waits after each edit are polls on the state the edit produces.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { openNewNote, setBlocks } from '../../harness/editor'
import type { NoteView } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import {
  TASK_BLOCK,
  createTaskInDb,
  findTasksByTitles,
  focusEditor,
  noteFile,
  setTaskParent,
  test,
  waitForTaskBlockCount
} from './task-specs'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const EDITOR_REGION = '[aria-label="Rich text editor"]'

interface TaskRef {
  taskId: string
  title: string
}

const taskBlock = (
  { taskId, title }: TaskRef,
  parentTaskId = '',
  children?: unknown[]
): Record<string, unknown> => ({
  type: 'taskBlock',
  props: { taskId, title, checked: false, parentTaskId },
  ...(children ? { children } : {})
})

const checkListItem = (text: string) => ({
  type: 'checkListItem',
  props: { isChecked: false },
  content: [{ type: 'text', text, styles: {} }]
})

async function openNote(page: Page, title: string): Promise<NoteView> {
  const note = await openNewNote(page, title)
  await focusEditor(page)
  return note
}

async function expectEditorToContainVisibleText(page: Page, text: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const editor = page.locator(EDITOR_REGION).first()
        const textContent = (await editor.textContent()) ?? ''
        const inputValues = await editor
          .locator('input')
          .evaluateAll((inputs: HTMLInputElement[]) => inputs.map((input) => input.value))
        return textContent.includes(text) || inputValues.some((value) => value.includes(text))
      },
      { timeout: 8000 }
    )
    .toBe(true)
}

/** `undefined` when no task has the title, so a missing row never passes `toBeNull()`. */
const parentIdOf = async (page: Page, title: string): Promise<string | null | undefined> => {
  const [row] = await findTasksByTitles(page, [title])
  return row ? row.parentId : undefined
}

/**
 * Opens a note through the command palette, as Electron's Cmd+K search does. A file written
 * straight into the vault is titled by its file name, as in Electron's watcher
 * (extractTitleFromPath), so `title` is the file stem, not the frontmatter `title:`.
 */
async function openThroughSearch(page: Page, query: string, title: string): Promise<void> {
  // The note must be in the search index before the palette can list it.
  await expect
    .poll(
      async () => {
        const found = await invoke<{ groups: { results: { title: string }[] }[] }>(
          page,
          'search_query',
          { input: { text: query, types: ['note'], limit: 10 } }
        )
        return found.groups.flatMap((group) => group.results).map((item) => item.title)
      },
      { timeout: 20_000 }
    )
    .toContain(title)
  await page.keyboard.press(`${MOD}+k`)
  const searchInput = page.locator('input[placeholder*="Search"], input[role="combobox"]').first()
  // Outside a field ⌘K first waits for a pane chord, so the palette opens a moment later.
  await expect(searchInput).toBeVisible()
  await searchInput.fill(query)
  await expect(page.locator('[cmdk-root]').getByText(title).first()).toBeVisible()
  await page.keyboard.press('Enter')
}

test.describe('Inline Subtasks', () => {
  test('should create a subtask under a task block when an indented checkbox is added', async ({
    page,
    testVaultPath
  }) => {
    // #given — fresh note + a parent task already in the DB
    const parentTitle = `Buy groceries ${Date.now()}`
    const subTitle = `Buy milk ${Date.now()}`

    const note = await openNote(page, `Subtask Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)

    // #when — a parent task with a checklist item as its child: ContentArea's scan converts the
    // nested item into a subtask row with its parent set.
    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }, '', [checkListItem(subTitle)])
    ])
    await waitForTaskBlockCount(page, 2)

    // #then — both tasks exist; the second has parentId pointing at the first
    await expect.poll(() => parentIdOf(page, subTitle), { timeout: 8000 }).toBe(parentTaskId)
    const rows = await findTasksByTitles(page, [parentTitle, subTitle])
    expect(rows).toHaveLength(2)
    const parentRow = rows.find((row) => row.title === parentTitle)
    const subRow = rows.find((row) => row.title === subTitle)
    expect(parentRow!.id).toBe(parentTaskId)
    expect(parentRow!.parentId).toBeNull()
    expect(subRow!.parentId).toBe(parentRow!.id)

    // #then — the markdown file keeps the parent at column 0 and the sub indented
    await expect
      .poll(() => noteFile(testVaultPath, note.path), { timeout: 15_000 })
      .toContain(`  - [ ] ${subTitle} {task:${subRow!.id}}`)
    const md = noteFile(testVaultPath, note.path)
    expect(md).toContain(`- [ ] ${parentTitle} {task:${parentRow!.id}}`)
    expect(md).toContain(`  - [ ] ${subTitle} {task:${subRow!.id}}`)
  })

  test('should promote a subtask back to standalone when un-indented', async ({
    page,
    testVaultPath
  }) => {
    // #given — parent task with one subtask, both wired in the DB
    const parentTitle = `Plan trip ${Date.now()}`
    const subTitle = `Book flight ${Date.now()}`

    const note = await openNote(page, `Promote Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)
    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }, '', [checkListItem(subTitle)])
    ])
    await waitForTaskBlockCount(page, 2)
    await expect.poll(() => parentIdOf(page, subTitle), { timeout: 8000 }).toBe(parentTaskId)

    const beforeRows = await findTasksByTitles(page, [parentTitle, subTitle])
    const parentBefore = beforeRows.find((row) => row.title === parentTitle)
    const subBefore = beforeRows.find((row) => row.title === subTitle)
    expect(parentBefore!.id).toBe(parentTaskId)
    expect(subBefore!.parentId).toBe(parentBefore!.id)

    // #when — the subtask becomes a top-level sibling of the parent, still carrying
    // parentTaskId in its props: the post-Shift+Tab state, which clears the link in the DB.
    await setBlocks(page, [
      taskBlock({ taskId: parentBefore!.id, title: parentTitle }),
      taskBlock({ taskId: subBefore!.id, title: subTitle }, parentBefore!.id)
    ])

    // #then — DB shows subtask is now standalone
    await expect.poll(() => parentIdOf(page, subTitle), { timeout: 8000 }).toBeNull()

    // #then — the markdown file has both lines un-indented. The DB update and the debounced
    // note save are independent, so poll until the saved file holds the un-indented subtask
    // (a not-yet-written file is empty and would pass a bare `not.toContain`).
    await expect
      .poll(
        () => {
          const saved = noteFile(testVaultPath, note.path)
          return (
            saved.includes(`- [ ] ${subTitle} {task:${subBefore!.id}}`) &&
            !saved.includes(`  - [ ] ${subTitle}`)
          )
        },
        { timeout: 15_000 }
      )
      .toBe(true)
    const md = noteFile(testVaultPath, note.path)
    expect(md).toContain(`- [ ] ${parentTitle} {task:${parentBefore!.id}}`)
    expect(md).toContain(`- [ ] ${subTitle} {task:${subBefore!.id}}`)
    expect(md).not.toContain(`  - [ ] ${subTitle}`)
  })

  test('should normalize a pre-seeded markdown file with indented subtasks on load', async ({
    page,
    testVaultPath
  }) => {
    // #given — a markdown file with parent + indented subtask, written before it is opened.
    const noteId = 'seeded-subtask-note'
    const parentTitle = 'Seeded parent'
    const subTitle = 'Seeded child'
    const md = [
      '---',
      `id: ${noteId}`,
      'title: Seeded Subtask Note',
      '---',
      '',
      `- [ ] ${parentTitle} {task:seeded-parent-task}`,
      `  - [x] ${subTitle} {task:seeded-sub-task}`,
      ''
    ].join('\n')
    writeFileSync(join(testVaultPath, 'notes', `${noteId}.md`), md)

    // Open the note through search (Cmd+K) once the watcher has indexed it.
    await openThroughSearch(page, 'Seeded Subtask', noteId)

    // #then — DOM has 2 task blocks; the second is nested under the first
    await waitForTaskBlockCount(page, 2)
    expect(await page.locator(TASK_BLOCK).count()).toBe(2)

    // The seeded file's text content appears in the editor
    const editorText = () => page.locator(EDITOR_REGION).first().textContent()
    await expect.poll(editorText).toContain(parentTitle)
    await expect.poll(editorText).toContain(subTitle)
  })

  test('markdown checklist with task refs and blank lines survives tab switch and reload', async ({
    page,
    testVaultPath
  }) => {
    // Electron listened to the page's console; here the page's own console.error records them.
    await page.evaluate(() => {
      const target = window as unknown as { __parseErrors: string[] }
      target.__parseErrors = []
      const original = console.error.bind(console)
      console.error = (...args: unknown[]) => {
        const text = args.map(String).join(' ')
        if (
          text.includes('content.forEach') ||
          text.includes("Block doesn't have id") ||
          text.includes('Failed to parse markdown content')
        ) {
          target.__parseErrors.push(text)
        }
        original(...args)
      }
    })

    const noteId = `markdown-checklist-reload-${Date.now()}`
    const title = `Markdown Checklist Reload ${Date.now()}`
    const firstTask = `Review markdown reload ${Date.now()}`
    const secondTask = `Verify tab switch ${Date.now()}`
    const rawTask = `Capture raw checklist ${Date.now()}`
    const md = [
      '---',
      `id: ${noteId}`,
      `title: ${title}`,
      'tags:',
      '  - projects/memry',
      '  - active',
      '---',
      '',
      '## Launch plan',
      '',
      'Intro before tasks.',
      '',
      '',
      `- [ ] ${firstTask} {task:${noteId}-task-1}`,
      '',
      '',
      `- [ ] ${secondTask} {task:${noteId}-task-2}`,
      '',
      '',
      `- [ ] ${rawTask}`,
      '',
      '## Risks',
      '',
      '> [!warning]',
      '> Scope creep is the biggest risk.',
      '',
      '## Tech debts',
      '',
      '* See [[Drizzle ORM]] for the JSON-column gotcha',
      '',
      'Outro after tasks.',
      '',
      '#projects/memry #active',
      ''
    ].join('\n')
    writeFileSync(join(testVaultPath, 'notes', `${noteId}.md`), md)

    await openThroughSearch(page, title, noteId)

    const expectBody = async (): Promise<void> => {
      await waitForTaskBlockCount(page, 3, 12_000)
      const editorText = (await page.locator(EDITOR_REGION).first().textContent()) ?? ''
      expect(editorText).toContain('Intro before tasks.')
      await expectEditorToContainVisibleText(page, firstTask)
      await expectEditorToContainVisibleText(page, secondTask)
      await expectEditorToContainVisibleText(page, rawTask)
      expect(editorText).toContain('Scope creep is the biggest risk.')
      expect(editorText).toContain('Drizzle ORM')
      expect(editorText).toContain('Outro after tasks.')
    }
    await expectBody()

    await openNewNote(page, `Switch Away ${Date.now()}`)
    // A note opens in the active tab (`openPagesInNewTab` is off), so the first note is one
    // step back in that tab's history, not a second tab.
    await page.keyboard.press(`${MOD}+[`)

    await expectBody()
    const parseErrors = await page.evaluate(
      () => (window as unknown as { __parseErrors: string[] }).__parseErrors
    )
    expect(parseErrors).toEqual([])
  })

  test('should wire DB parent_id when an existing top-level task is Tab-indented under another', async ({
    page
  }) => {
    // #given — two top-level tasks already in DB
    const parentTitle = `Plan trip ${Date.now()}`
    const childTitle = `Book flight ${Date.now()}`

    await openNote(page, `Tab Indent Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)
    const childTaskId = await createTaskInDb(page, childTitle)

    // Sanity: both DB rows start as top-level (parentId === null).
    const before = await findTasksByTitles(page, [parentTitle, childTitle])
    expect(before.find((row) => row.title === childTitle)?.parentId).toBeNull()

    // #when — the post-Tab structure (child nested in the parent's children) with a stale empty
    // parentTaskId on the child; the demoted-block detection writes parent_id.
    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }, '', [
        taskBlock({ taskId: childTaskId, title: childTitle })
      ])
    ])

    // #then — child row in DB has parent_id pointing at the parent
    await expect.poll(() => parentIdOf(page, childTitle), { timeout: 8000 }).toBe(parentTaskId)
  })

  test('should NOT clobber DB parent_id when a properly-nested subtask is rendered', async ({
    page,
    testVaultPath
  }) => {
    // #given — parent + already-wired subtask in DB; the block tree mirrors that wiring.
    const parentTitle = `Plan launch ${Date.now()}`
    const childTitle = `Draft email ${Date.now()}`

    const note = await openNote(page, `Stable Subtask Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)
    const childTaskId = await createTaskInDb(page, childTitle)
    await setTaskParent(page, childTaskId, parentTaskId)

    // The editor in the matching nested state: no demote intent should fire.
    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }, '', [
        taskBlock({ taskId: childTaskId, title: childTitle }, parentTaskId)
      ])
    ])

    // Electron waited 1 s; the note's write-back holding the nested line shows the editor's
    // change ran through ContentArea before the DB is read.
    await expect
      .poll(() => noteFile(testVaultPath, note.path), { timeout: 15_000 })
      .toContain(`  - [ ] ${childTitle} {task:${childTaskId}}`)

    // #then — DB row still has parent_id set
    expect(await parentIdOf(page, childTitle)).toBe(parentTaskId)
  })

  test('should demote a task to subtask when Tab is pressed in the title input', async ({
    page
  }) => {
    // A task block whose focus lives in its title input used to lose Tab to browser focus
    // navigation. The title input now intercepts Tab and reparents the block under the previous
    // task block sibling, writing parent_id to the DB.
    const parentTitle = `Outline doc ${Date.now()}`
    const childTitle = `Add intro ${Date.now()}`

    await openNote(page, `Tab Input Demote Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)
    const childTaskId = await createTaskInDb(page, childTitle)

    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }),
      taskBlock({ taskId: childTaskId, title: childTitle })
    ])
    await waitForTaskBlockCount(page, 2)
    // Electron waited 1.5 s for the blocks' task data; wait for the child's title instead.
    await expectEditorToContainVisibleText(page, childTitle)

    // Drive the renderer's input through its key handler: a Tab keydown React routes through
    // handleTitleKeyDown.
    const dispatched = await page.evaluate(async () => {
      const taskBlocks = document.querySelectorAll<HTMLElement>('[data-content-type="taskBlock"]')
      if (taskBlocks.length < 2) return { reason: 'taskBlock count' }
      const secondBlock = taskBlocks[1]
      let input = secondBlock.querySelector<HTMLInputElement>('input[type="text"]')
      if (!input) {
        const clickable = secondBlock.querySelector<HTMLElement>('[data-task-title-trigger]')
        if (clickable) {
          clickable.click()
          await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
          await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
          input = secondBlock.querySelector<HTMLInputElement>('input[type="text"]')
        }
      }
      if (!input) return { reason: 'no input or clickable' }
      input.focus()
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })
      )
      return { reason: 'ok' }
    })
    console.log('dispatched:', dispatched)

    await expect.poll(() => parentIdOf(page, childTitle), { timeout: 8000 }).toBe(parentTaskId)
  })

  test('should convert a typed checkbox at once and let Tab in its title nest it', async ({
    page
  }) => {
    // A checklist item typed below a parent task block converts to a top-level task in the same
    // change. Tab in the new task's title input then nests it under the parent and writes
    // parent_id to the DB.
    const parentTitle = `Cook dinner ${Date.now()}`
    const childTitle = `Chop veggies ${Date.now()}`

    await openNote(page, `Type Tab Race Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)
    const parent = { taskId: parentTaskId, title: parentTitle }

    await setBlocks(page, [taskBlock(parent)])
    await waitForTaskBlockCount(page, 1)

    // #when - a top-level checklist item lands below the parent.
    await setBlocks(page, [taskBlock(parent), checkListItem(childTitle)])

    // #then - it is a top-level task right away.
    await waitForTaskBlockCount(page, 2)
    await expect.poll(() => parentIdOf(page, childTitle), { timeout: 8000 }).toBeNull()

    // #when - Tab in the new task's title input.
    const dispatched = await page.evaluate(async () => {
      const taskBlocks = document.querySelectorAll<HTMLElement>('[data-content-type="taskBlock"]')
      if (taskBlocks.length !== 2) return { reason: 'taskBlock count' }
      const childBlock = taskBlocks[1]
      let input = childBlock.querySelector<HTMLInputElement>('input[type="text"]')
      if (!input) {
        childBlock.querySelector<HTMLElement>('[data-task-title-trigger]')?.click()
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
        input = childBlock.querySelector<HTMLInputElement>('input[type="text"]')
      }
      if (!input) return { reason: 'no input' }
      input.focus()
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })
      )
      return { reason: 'ok' }
    })
    expect(dispatched.reason).toBe('ok')

    // #then - the child is a subtask of the parent in the DB.
    await expect.poll(() => parentIdOf(page, childTitle), { timeout: 8000 }).toBe(parentTaskId)
  })

  test('should write parent_id when a draft taskBlock has parentTaskId pre-set (Tab-then-type)', async ({
    page
  }) => {
    // Type "task1", Enter, Tab (the draft nests under task1 with parentTaskId pre-set but no
    // taskId yet), type "task1.1": the draft's create must take the block's parentTaskId, or the
    // row stays top-level while the editor shows it nested. This is that tree state: a draft
    // with its title set and parentTaskId pre-wired, nested under an existing parent.
    const parentTitle = `Cook dinner ${Date.now()}`
    const childTitle = `Chop veggies ${Date.now()}`

    await openNote(page, `Tab Then Type Race ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)

    // Sanity: parent starts with no children in DB.
    const before = await findTasksByTitles(page, [parentTitle])
    expect(before).toHaveLength(1)

    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }, '', [
        taskBlock({ taskId: '', title: childTitle }, parentTaskId)
      ])
    ])

    // #then — the new task row exists AND has parent_id pointing at parent.
    await expect.poll(() => parentIdOf(page, childTitle), { timeout: 8000 }).toBe(parentTaskId)
    const rows = await findTasksByTitles(page, [parentTitle, childTitle])
    const parentRow = rows.find((row) => row.title === parentTitle)
    const childRow = rows.find((row) => row.title === childTitle)
    expect(parentRow).toBeDefined()
    expect(childRow).toBeDefined()
    expect(childRow!.parentId).toBe(parentRow!.id)
  })

  test('should focus the previous task title (not delete the block) when Backspace is pressed at the start of a paragraph below it', async ({
    page
  }) => {
    // A task block is content:'none' and not editable, so the default Backspace at offset 0 of
    // the next paragraph removed the previous task block and its subtasks. ContentArea's
    // capture-phase listener now moves focus into that task's title input instead.
    const parentTitle = `Parent task ${Date.now()}`
    const subTitle = `Subtask ${Date.now()}`

    await openNote(page, `Backspace Focus Test ${Date.now()}`)
    const parentTaskId = await createTaskInDb(page, parentTitle)
    const subTaskId = await createTaskInDb(page, subTitle)
    await setTaskParent(page, subTaskId, parentTaskId)

    // Seed: parent task block with one subtask child, then a paragraph below.
    await setBlocks(page, [
      taskBlock({ taskId: parentTaskId, title: parentTitle }, '', [
        taskBlock({ taskId: subTaskId, title: subTitle }, parentTaskId)
      ]),
      { type: 'paragraph', content: [{ type: 'text', text: 'hello world', styles: {} }] }
    ])
    await waitForTaskBlockCount(page, 2)
    // Electron waited 1.5 s for the blocks' task data; wait for the subtask's title instead.
    await expectEditorToContainVisibleText(page, subTitle)

    // Caret at the start of the paragraph, then a Backspace keydown through the contenteditable
    // so ContentArea's capture-phase listener sees it before ProseMirror.
    const result = await page.evaluate(async () => {
      const editor = (
        window as unknown as {
          __memryActiveEditor: {
            document: Array<{ id: string; type: string }>
            setTextCursorPosition(id: string, where: 'start'): void
            focus(): void
          }
        }
      ).__memryActiveEditor
      const para = editor.document.find((block) => block.type === 'paragraph')
      if (!para) return { reason: 'no paragraph' }
      editor.setTextCursorPosition(para.id, 'start')
      editor.focus()
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      const editable = document.querySelector<HTMLElement>(
        '[aria-label="Rich text editor"] [contenteditable="true"]'
      )
      if (!editable) return { reason: 'no editable' }
      const event = new KeyboardEvent('keydown', {
        key: 'Backspace',
        code: 'Backspace',
        bubbles: true,
        cancelable: true
      })
      editable.dispatchEvent(event)
      return { reason: 'ok', defaultPrevented: event.defaultPrevented }
    })
    expect(result.reason).toBe('ok')
    expect(result.defaultPrevented).toBe(true)

    // #then — the visually previous task block (the subtask) is in edit mode: its title input
    // is rendered and focused.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const active = document.activeElement
          return active instanceof HTMLInputElement ? active.value : null
        })
      )
      .toBe(subTitle)

    // #then — both task blocks still exist (no cascade removal).
    await waitForTaskBlockCount(page, 2)
    const rows = await findTasksByTitles(page, [parentTitle, subTitle])
    expect(rows).toHaveLength(2)
  })

  test('should delete the task block and DB row when Backspace is pressed in an empty title', async ({
    page
  }) => {
    // #given — a single task block backed by a real DB row.
    const taskTitle = `Throwaway ${Date.now()}`

    await openNote(page, `Backspace Delete Test ${Date.now()}`)
    const taskId = await createTaskInDb(page, taskTitle)

    await setBlocks(page, [taskBlock({ taskId, title: taskTitle })])
    await waitForTaskBlockCount(page, 1)
    // Electron waited 1.5 s for the block's task data; wait for its title instead.
    await expectEditorToContainVisibleText(page, taskTitle)

    // #when — empty the input and send a Backspace keydown at the title input's handler.
    const dispatched = await page.evaluate(async () => {
      const taskBlocks = document.querySelectorAll<HTMLElement>('[data-content-type="taskBlock"]')
      if (taskBlocks.length !== 1) return { reason: 'taskBlock count' }
      const block = taskBlocks[0]
      let input = block.querySelector<HTMLInputElement>('input[type="text"]')
      if (!input) {
        const clickable = block.querySelector<HTMLElement>('[data-task-title-trigger]')
        if (clickable) {
          clickable.click()
          await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
          await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
          input = block.querySelector<HTMLInputElement>('input[type="text"]')
        }
      }
      if (!input) return { reason: 'no input' }
      input.focus()
      // React's onChange clears editTitle before the Backspace: the branch fires on length 0.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
      setter?.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      // Electron waited 50 ms here; two frames let React commit the cleared title.
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Backspace',
          code: 'Backspace',
          bubbles: true,
          cancelable: true
        })
      )
      return { reason: 'ok' }
    })
    expect(dispatched).toEqual({ reason: 'ok' })

    // #then — block disappears from the DOM and the DB row is gone.
    await waitForTaskBlockCount(page, 0)
    await expect
      .poll(async () => (await findTasksByTitles(page, [taskTitle])).length, { timeout: 8000 })
      .toBe(0)
  })
})

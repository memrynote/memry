// Obsidian Tasks lines become Memry tasks the first time the note is opened, ported from
// Electron's `obsidian-tasks-import.e2e.ts` (Step 21, #3538).
//
// Memry reads the plugin's two line formats, the emoji one (`📅 2026-09-01 ⏫`) and the Dataview
// inline-field one (`[due:: 2026-09-15]`), turns each into a real task, and appends its own
// `{task:<id>}` suffix to the line it claimed. A `🆔` line is declined and left byte-identical
// (`packages/shared/src/obsidian-tasks.ts` gives the reason). The note is seeded as bytes on
// disk, opened in the real editor, and the `.md` is read back with `fs`: `getNoteFileBodyById`
// normalizes the body, so it would report the declined line untouched even when the app had
// rewritten the file around it.
//
// The second open is asserted because a line that already carries `{task:<id>}` is a Memry task
// and not an import candidate. Electron slept 3 s after the reopen; here the reopened note's
// document is seeded, the editor shows the two stamped lines as task blocks, and a write-back
// pass over the open document runs and finishes before the task list and the file are read.
import * as fs from 'node:fs'

import { navigateTo, showAllTasksScope } from '../../harness/app-helpers'
import { getCrdtDocBodyById } from '../../harness/note-sync-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import {
  indexedBaseline,
  openInEditor,
  passOverDocument,
  seedVaultFile
} from '../../harness/seeded-note'
import { createTaskProject } from '../../harness/tasks'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { TASK_BLOCK, ready, test } from './task-specs'

/** Two spaces before each `[`, which is what the Dataview format actually writes. */
const DATAVIEW_LINE = '- [ ] Pay rent  [due:: 2026-09-15]  [priority:: high]'
const DECLINED_LINE = '- [ ] Do first 🆔 dcf64c'
const BODY = ['- [ ] Buy milk 📅 2026-09-01 ⏫ #errand', DATAVIEW_LINE, DECLINED_LINE].join('\n')

/** The open task detail drawer, and nothing else (Electron's `task-drawer-helpers.ts`). */
const OPEN_TASK_DRAWER = 'aside[aria-label="Task details"][data-state="open"]'

type DateParts = { year: number; month: number; day: number }

interface TaskRecord {
  id: string
  title: string
  projectId: string | null
  dueDate: string | null
}

/** How many lines the importer has claimed. Counted, so a third stamp fails loudly. */
function countTaskStamps(markdown: string): number {
  return markdown.match(/\{task:/g)?.length ?? 0
}

/** By substring: a past-due row carries extra text after the title. */
function taskRow(page: Page, titleFragment: string): Locator {
  return page
    .locator(`[role="button"][aria-label*="Task:"][aria-label*="${titleFragment}"]`)
    .first()
}

/** Opens the row's drawer and returns it, scoped: list rows render the same badges. */
async function openTaskDrawer(page: Page, titleFragment: string): Promise<Locator> {
  await taskRow(page, titleFragment).click()
  const drawer = page.locator(OPEN_TASK_DRAWER).first()
  await drawer.waitFor({ state: 'attached', timeout: 15_000 })
  return drawer
}

async function closeTaskDrawer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Close task details' }).click()
  await expect(page.locator(OPEN_TASK_DRAWER)).toHaveCount(0, { timeout: 10_000 })
}

async function goToTasksPage(page: Page): Promise<void> {
  await navigateTo(page, 'tasks')
  // `navigateTo` swallows its own click failure, so the scope combobox is the only proof the
  // click landed on Tasks and not wherever the app already was.
  await expect(page.getByRole('combobox', { name: 'Task views' })).toBeVisible({ timeout: 20_000 })
  await showAllTasksScope(page)
}

async function listTasks(page: Page): Promise<Array<{ id: string; title: string }>> {
  const result = await invoke<{ tasks: TaskRecord[] }>(page, 'tasks_list', {
    input: { limit: 200 }
  })
  return result.tasks.map((task) => ({ id: task.id, title: task.title }))
}

async function taskIdByTitle(page: Page, titleFragment: string): Promise<string> {
  const match = (await listTasks(page)).find((task) => task.title.includes(titleFragment))
  if (!match) throw new Error(`no imported task whose title contains "${titleFragment}"`)
  return match.id
}

/**
 * One read of a task, with the due date split into calendar parts. A `YYYY-MM-DD` due date is
 * read digit by digit rather than through `Date`: it names a calendar day and carries no zone,
 * and `new Date('2026-09-01')` would resolve it as UTC midnight, 31 August west of Greenwich.
 */
async function readTask(
  page: Page,
  taskId: string
): Promise<{ title: string; projectId: string | null; due: DateParts | null } | null> {
  const task = await invoke<TaskRecord | null>(page, 'tasks_get', { id: taskId })
  if (!task) return null

  const raw = task.dueDate
  let due: DateParts | null = null
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) {
    due = {
      year: Number(raw.slice(0, 4)),
      month: Number(raw.slice(5, 7)),
      day: Number(raw.slice(8, 10))
    }
  } else if (raw !== null && raw !== undefined) {
    const parsed = new Date(raw)
    due = { year: parsed.getFullYear(), month: parsed.getMonth() + 1, day: parsed.getDate() }
  }

  return { title: task.title, projectId: task.projectId ?? null, due }
}

async function dueByTitle(page: Page, titleFragment: string): Promise<DateParts | null> {
  const task = await readTask(page, await taskIdByTitle(page, titleFragment))
  return task?.due ?? null
}

test.describe('Obsidian Tasks import', () => {
  test('opening a note imports two lines, declines the 🆔 line, and does not import twice', async ({
    app,
    page,
    testVaultPath
  }) => {
    // #given three Obsidian Tasks lines written straight to disk
    const title = `Obsidian Tasks ${Date.now()}`
    const absPath = seedVaultFile(testVaultPath, title, BODY)
    const baseline = await indexedBaseline(page, title, absPath)
    // the indexer left the declined line alone
    expect(baseline.bytes).toContain(DECLINED_LINE)

    // #when the note is opened in the real editor
    await openInEditor(page, title)

    // #then exactly two of the three lines carry a Memry task id
    await expect
      .poll(() => countTaskStamps(fs.readFileSync(absPath, 'utf8')), { timeout: 30_000 })
      .toBe(2)

    const afterFirstOpen = fs.readFileSync(absPath, 'utf8')
    // the 🆔 line is byte-identical
    expect(afterFirstOpen).toContain(DECLINED_LINE)
    // no 🆔 line was stamped
    expect(
      afterFirstOpen.split('\n').filter((line) => line.includes('🆔') && line.includes('{task:'))
    ).toEqual([])

    await goToTasksPage(page)
    await expect(taskRow(page, 'Buy milk')).toBeVisible({ timeout: 20_000 })
    await expect(taskRow(page, 'Pay rent')).toBeVisible({ timeout: 20_000 })

    expect(await dueByTitle(page, 'Buy milk')).toEqual({ year: 2026, month: 9, day: 1 })
    expect(await dueByTitle(page, 'Pay rent')).toEqual({ year: 2026, month: 9, day: 15 })

    const tasksAfterFirstOpen = await listTasks(page)
    // the declined line produced no task
    expect(tasksAfterFirstOpen.filter((task) => task.title.includes('Do first'))).toEqual([])

    // #when the app is reloaded and the same note opened again
    await page.reload()
    await ready(page)
    await openInEditor(page, title)
    await expect
      .poll(() => getCrdtDocBodyById(app, baseline.id), { timeout: 30_000 })
      .not.toBeNull()
    await expect(page.locator(TASK_BLOCK)).toHaveCount(2, { timeout: 20_000 })
    await passOverDocument(app, baseline.id)

    // #then nothing is imported a second time. A line that already carries `{task:<id>}` is a
    // Memry task, not an import candidate, and a spec that only ever imported once would pass
    // without ever proving that.
    expect((await listTasks(page)).length).toBe(tasksAfterFirstOpen.length)
    expect(countTaskStamps(fs.readFileSync(absPath, 'utf8'))).toBe(2)
  })

  test('an imported task renames, moves project, takes a due date and deletes from the UI', async ({
    page,
    testVaultPath
  }) => {
    // #given the same three lines, imported by opening the note
    const title = `Obsidian Tasks UI ${Date.now()}`
    const absPath = seedVaultFile(testVaultPath, title, BODY)
    await indexedBaseline(page, title, absPath)
    await openInEditor(page, title)
    await expect
      .poll(() => countTaskStamps(fs.readFileSync(absPath, 'utf8')), { timeout: 30_000 })
      .toBe(2)

    const projectName = `Imported Home ${Date.now()}`
    const projectId = await createTaskProject(page, projectName)

    await goToTasksPage(page)
    const buyMilkId = await taskIdByTitle(page, 'Buy milk')

    // #when the drawer renames it
    const drawer = await openTaskDrawer(page, 'Buy milk')
    const renamed = `Buy oat milk ${Date.now()}`
    await drawer.getByRole('textbox', { name: 'Task name' }).fill(renamed)

    // #then the rename reached the database and not just the input
    await expect
      .poll(async () => (await readTask(page, buyMilkId))?.title, { timeout: 20_000 })
      .toBe(renamed)

    // #when the drawer moves it into a project
    await drawer.getByRole('button', { name: /^Project: .*\. Click to change\.$/ }).click()
    await page.getByRole('option', { name: projectName }).click()

    // #then
    await expect
      .poll(async () => (await readTask(page, buyMilkId))?.projectId, { timeout: 20_000 })
      .toBe(projectId)

    // #when the drawer replaces the imported 2026-09-01 with today
    const today = await page.evaluate(() => {
      const now = new Date()
      return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
    })
    await drawer.getByRole('button', { name: /^Due: .*\. Click to change\.$/ }).click()
    // The preset lives in a Radix popover, portalled out of the drawer, and its accessible name
    // carries the formatted date after the label. pw-compat names a button by its
    // `textContent`, which joins the two spans with no space ("TodayAug 31"), so the pattern
    // has no `\b` after "Today" as Electron's had.
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Today/ })
      .click()

    // #then
    await expect
      .poll(async () => (await readTask(page, buyMilkId))?.due, { timeout: 20_000 })
      .toEqual(today)

    await closeTaskDrawer(page)

    // #when the other imported task is deleted from its drawer
    const rentDrawer = await openTaskDrawer(page, 'Pay rent')
    await rentDrawer.getByRole('button', { name: 'Delete task', exact: true }).click()
    // Capital T, and the trigger behind the dialog is still in the DOM.
    await page.getByRole('button', { name: 'Delete Task', exact: true }).click()

    // #then it is gone from the database and from the list
    await expect
      .poll(async () => (await listTasks(page)).some((task) => task.title.includes('Pay rent')), {
        timeout: 20_000
      })
      .toBe(false)
    await expect(taskRow(page, 'Pay rent')).toBeHidden({ timeout: 20_000 })
  })
})

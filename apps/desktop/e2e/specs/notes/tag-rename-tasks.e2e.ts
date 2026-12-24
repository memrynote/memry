// A tag renamed, merged and deleted from its tab's "Tag actions" menu reaches every item that
// carries it, not only notes (#3517): a task's tags, a note's file and a journal day's file. The
// rename runs the core's shared pass over the tasks and each note and day holder in turn
// (`crates/memry-desktop-kernel/src/notes/tag_rename.rs:11-15`), as Electron's `renameTagEverywhere`
// retags tasks beside notes (`electron-final:src/main/tags/rename-tag.ts:68-70,166-168`).
// `tags-rename-delete.e2e.ts` covers the notes alone.
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expandTagsSection, listedTags, openTagTab, unique, vaultOpen } from '../../harness/tags'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { noteFile } from '../tasks/task-specs'

interface TaskMutation {
  success: boolean
  error?: string | null
  task: { id: string } | null
}

/** A task in the Inbox project carrying `tags`, as the task editor saves one. */
async function createTaggedTask(page: Page, title: string, tags: string[]): Promise<string> {
  const { projects } = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
    page,
    'tasks_project_list'
  )
  const project = projects.find((candidate) => candidate.isInbox) ?? projects[0]
  if (!project) throw new Error('no default project found')
  const created = await invoke<TaskMutation>(page, 'tasks_create', {
    input: { projectId: project.id, title, tags }
  })
  if (!created.success || !created.task) throw new Error(created.error ?? 'task failed')
  return created.task.id
}

const taskTags = async (page: Page, id: string): Promise<string[] | null> =>
  (await invoke<{ tags: string[] } | null>(page, 'tasks_get', { id }))?.tags ?? null

const listedNames = async (page: Page): Promise<string[]> =>
  (await listedTags(page)).map((tag) => tag.name)

async function renameFromTab(page: Page, from: string, to: string): Promise<void> {
  await openTagTab(page, from)
  await page.locator('button[aria-label="Tag actions"]').click()
  await page.getByRole('menuitem', { name: 'Rename tag' }).click()
  const input = page.locator('#tag-rename-input')
  await expect(input).toHaveValue(from)
  await input.fill(to)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('[role="tab"]').filter({ hasText: from })).toHaveCount(0, {
    timeout: 10_000
  })
}

test('a renamed tag reaches the task, the note file and the journal day file', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const u = unique()
  const [from, to] = [`old${u}`, `new${u}`]
  const note = await createNote(page, { title: `Rename Note ${u}`, content: 'Plain', tags: [from] })
  const taskId = await createTaggedTask(page, `Rename Task ${u}`, [from])
  const date = '2024-03-05'
  await invoke(page, 'journal_create_entry', { input: { date, content: `Day body #${from}` } })
  const dayPath = `journal/${date}.md`
  await expect.poll(() => noteFile(testVaultPath, note.path), { timeout: 10_000 }).toContain(from)
  await expect
    .poll(() => noteFile(testVaultPath, dayPath), { timeout: 10_000 })
    .toContain(`#${from}`)

  await renameFromTab(page, from, to)

  await expect.poll(() => taskTags(page, taskId), { timeout: 15_000 }).toEqual([to])
  await expect.poll(() => noteFile(testVaultPath, note.path), { timeout: 15_000 }).toContain(to)
  expect(noteFile(testVaultPath, note.path)).not.toContain(from)
  await expect.poll(() => noteFile(testVaultPath, dayPath), { timeout: 15_000 }).toContain(`#${to}`)
  expect(noteFile(testVaultPath, dayPath)).not.toContain(from)
  const names = await listedNames(page)
  expect(names).toContain(to)
  expect(names).not.toContain(from)
  await expandTagsSection(page)
  await expect(page.getByRole('button', { name: from, exact: true })).toHaveCount(0)
})

test('a rename onto a name the vault holds merges, and the task holds it once', async ({
  page
}) => {
  await vaultOpen(page)
  const u = unique()
  const [from, to] = [`merging${u}`, `kept${u}`]
  await createNote(page, { title: `Merge From ${u}`, content: 'Plain', tags: [from] })
  await createNote(page, { title: `Merge Into ${u}`, content: 'Plain', tags: [to] })
  const taskId = await createTaggedTask(page, `Merge Task ${u}`, [from, to])

  await renameFromTab(page, from, to)

  await expect.poll(() => taskTags(page, taskId), { timeout: 15_000 }).toEqual([to])
  const listed = await listedTags(page)
  expect(listed.map((tag) => tag.name)).not.toContain(from)
  expect(listed.filter((tag) => tag.name === to)).toHaveLength(1)
})

test('a deleted tag leaves the task', async ({ page }) => {
  await vaultOpen(page)
  const u = unique()
  const [tag, other] = [`gone${u}`, `stays${u}`]
  await createNote(page, { title: `Delete Note ${u}`, content: 'Plain', tags: [tag] })
  const taskId = await createTaggedTask(page, `Delete Task ${u}`, [tag, other])
  await openTagTab(page, tag)

  await page.locator('button[aria-label="Tag actions"]').click()
  await page.getByRole('menuitem', { name: 'Delete tag' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByText(`Delete tag #${tag}?`)).toBeVisible()
  await dialog.getByRole('button', { name: 'Delete tag' }).click()

  // The delete retags the tasks before it writes any note file, so the task's tags settle while
  // the note still carries the tag. The tab closes once `tags_delete` answered, after every file
  // is written (`use-tag-scope-actions.ts`); the list then follows the index, which measures a
  // written note within `MEASURE_WAIT` or on its next pass (`commands/tags_retag.rs`).
  await expect(page.locator('[role="tab"]').filter({ hasText: tag })).toHaveCount(0, {
    timeout: 15_000
  })
  await expect.poll(() => taskTags(page, taskId), { timeout: 15_000 }).toEqual([other])
  await expect.poll(() => listedNames(page), { timeout: 15_000 }).not.toContain(tag)
})

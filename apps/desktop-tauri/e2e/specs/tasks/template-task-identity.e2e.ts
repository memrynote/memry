// A template is a snapshot, so it must never carry a task's identity (#2331), ported from
// Electron's `template-task-identity.e2e.ts` (Step 21, #3538).
//
// A task lives in a note as `- [ ] Title {task:<id>}`. Before the fix the template editor turned
// every checkbox into a real `tasks` row with no note behind it, and a template body kept the
// `{task:<id>}` suffix. Every note made from that template then pointed at the SAME task.
//
// Electron slept 3 s past the editor's conversion debounce before it asserted nothing was minted.
// The Tauri editor converts a checkbox in the change that made it, with no debounce, and the
// template editor runs no task side effects at all (`runSideEffects={false}`). So once the edit
// is saved the spec waits on the editor's own state: the line still shows as a checkbox and no
// task block is on screen.
import { SELECTORS } from '../../harness/app-helpers'
import { typeInEditor } from '../../harness/editor'
import { getNoteFileBodyById } from '../../harness/note-sync-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { TASK_BLOCK, test, uniqueLabel } from './task-specs'

const CHECKBOX = '[data-content-type="checkListItem"]'

interface Mutation {
  success: boolean
  error?: string | null
  task?: { id: string } | null
}

async function templateContent(page: Page, id: string): Promise<string> {
  const template = await invoke<{ content: string } | null>(page, 'templates_get', { id })
  return template?.content ?? ''
}

async function taskIdsTitled(page: Page, title: string): Promise<string[]> {
  const res = await invoke<{ tasks: Array<{ id: string; title: string }> }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true, limit: 500 }
  })
  return res.tasks.filter((task) => task.title === title).map((task) => task.id)
}

/** Settings › Editor holds the Templates section; a row opens its template in the editor. */
async function openTemplateEditor(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Editor', exact: true }).click()

  const row = page.locator(`[role="button"][aria-label="${name}"]`)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.click()

  await page.locator(SELECTORS.noteEditor).first().waitFor({ state: 'visible', timeout: 15_000 })
}

test.describe('Template task identity', () => {
  test('a checkbox edited in the template editor stays a template line, not a task', async ({
    page
  }) => {
    const templateName = uniqueLabel('Checklist Template')
    const taskTitle = uniqueLabel('Water the plants')
    const marker = 'edited-in-e2e'

    const created = await invoke<{ id: string }>(page, 'templates_create', {
      input: { name: templateName, content: `Intro line.\n\n- [ ] ${taskTitle}` }
    })
    const templateId = created.id

    await openTemplateEditor(page, templateName)

    const paragraph = page.locator(SELECTORS.noteEditor).getByText('Intro line.')
    await paragraph.click()
    await page.keyboard.press('End')
    // WebDriver key actions put no text into a contenteditable (`harness/editor.ts`).
    await typeInEditor(page, ` ${marker}`)

    await expect
      .poll(() => templateContent(page, templateId), { timeout: 30_000 })
      .toContain(marker)

    await expect(page.locator(CHECKBOX).filter({ hasText: taskTitle })).toHaveCount(1)
    await expect(page.locator(TASK_BLOCK)).toHaveCount(0)

    // no task row minted by the template
    expect(await taskIdsTitled(page, taskTitle)).toEqual([])
    const content = await templateContent(page, templateId)
    expect(content).toContain(`- [ ] ${taskTitle}`)
    expect(content).not.toContain('{task:')
  })

  test('a note made from a template that carries a task does not share that task', async ({
    page
  }) => {
    const templateName = uniqueLabel('Task Template')
    const taskTitle = uniqueLabel('Call the plumber')
    const noteTitle = uniqueLabel('From Template')

    const { projects } = await invoke<{ projects: Array<{ id: string }> }>(
      page,
      'tasks_project_list'
    )
    const projectId = projects[0]?.id
    if (!projectId) throw new Error('no project to create the source task in')
    const task = await invoke<Mutation>(page, 'tasks_create', {
      input: { projectId, title: taskTitle }
    })
    if (!task.success || !task.task) throw new Error(task.error ?? 'task create failed')
    const sourceTaskId = task.task.id

    // What "Save as template" sends for a note that holds the task.
    const template = await invoke<{ id: string }>(page, 'templates_create', {
      input: { name: templateName, content: `- [ ] ${taskTitle} {task:${sourceTaskId}}` }
    })

    const note = await invoke<{ id: string }>(page, 'notes_create', {
      input: { title: noteTitle, content: '' }
    })
    // Rejects on failure, where Electron's `applyTemplate` answered `success: false`.
    await invoke(page, 'notes_apply_template', {
      input: { noteId: note.id, templateId: template.id, mode: 'full' }
    })

    const appliedBody = await getNoteFileBodyById(page, note.id)
    // the note does not inherit the template task id
    expect(appliedBody).not.toContain(`{task:${sourceTaskId}}`)
    expect(appliedBody).toContain(`- [ ] ${taskTitle}`)
  })
})

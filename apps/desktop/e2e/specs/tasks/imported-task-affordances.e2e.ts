// A checkbox line Memry has no `tasks` row for never wears task controls it cannot honour (#1907),
// ported from Electron's `imported-task-affordances.e2e.ts` (#3517). Two bodies an Obsidian vault
// produces: plain checkbox lines with no `{task:<id>}` suffix, which the editor converts into real
// tasks or leaves as checkboxes, and a `{task:<id>}` whose id resolves to no row, which is what a
// vault copied between installs looks like.
//
// The renderer marks a row it cannot act on `aria-busy` and strips its controls, so "an inert
// control is on screen" is exactly INERT_TASK_ROW surviving after the editor settles.
import { SELECTORS } from '../../harness/app-helpers'
import { invokeTest } from '../../harness/invoke-test'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { openInEditor } from '../../harness/seeded-note'
import { createTaskProject } from '../../harness/tasks'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { TASK_BLOCK, test, testOnTasksView } from './task-specs'

// The editor debounces a checkbox-to-task conversion by 600 ms and then makes a command round
// trip per line. Give the whole pass room to finish before deciding what is on screen; the
// assertions are about what stays on screen, so there is no state to poll for.
const SETTLE_MS = 4000

const INERT_TASK_ROW = '[role="button"][aria-label*="Task:"][aria-busy="true"]'
const TASK_ROW = SELECTORS.taskItem
const CHECKLIST_ITEM = '[data-content-type="checkListItem"], [data-node-type="checkListItem"]'

async function seedAndOpenNote(page: Page, title: string, body: string): Promise<void> {
  await createNote(page, { title, content: body })
  await openInEditor(page, title)
  await page.waitForTimeout(SETTLE_MS)
}

test.describe('imported checkbox lines', () => {
  test('checkbox lines with no {task:} suffix leave no inert task row', async ({ page }) => {
    // #given a note body written by Obsidian: checkboxes, no Memry suffix
    await seedAndOpenNote(
      page,
      'Obsidian groceries',
      [
        '# Groceries',
        '',
        '- [ ] Buy milk 2026-09-01',
        '- [x] Call the plumber',
        '- [ ] Renew the passport',
        ''
      ].join('\n')
    )

    // #then nothing on screen is a task row the app cannot act on
    expect(await page.locator(INERT_TASK_ROW).count()).toBe(0)

    // #and every line is accounted for: either a real task row or a plain checklist item. A line
    // that is neither has vanished from the note.
    const taskRows = await page.locator(TASK_ROW).count()
    const checklistItems = await page.locator(CHECKLIST_ITEM).count()
    expect(taskRows + checklistItems).toBeGreaterThanOrEqual(3)

    // #and each task row that did render exposes a live status control
    const rows = page.locator(TASK_ROW)
    for (let index = 0; index < taskRows; index++) {
      const row = rows.nth(index)
      expect(await row.getAttribute('aria-busy')).toBeNull()
      expect(await row.locator('button:not([disabled])').count()).toBeGreaterThan(0)
    }
  })

  test('a {task:<id>} that resolves to no row says so instead of faking a task', async ({
    page
  }) => {
    // #given a vault copied from another install: the suffix is well-formed, the row it names is
    // not here
    await seedAndOpenNote(
      page,
      'Copied vault note',
      ['# Carried over', '', '- [ ] Buy milk {task:from-another-install}', ''].join('\n')
    )

    // #then the block names its own state
    await expect(page.getByText('Task deleted')).toBeVisible({ timeout: 10_000 })

    // #and it is not dressed as a task
    expect(await page.locator(INERT_TASK_ROW).count()).toBe(0)
    expect(await page.locator(TASK_ROW).count()).toBe(0)

    // #and the only control it offers is the one that removes it, which works. The deepest div
    // holding the text is the block's row, so it comes last in document order.
    const notice = page.locator('div:has-text("Task deleted")').last().locator(':scope > button')
    await expect(notice).toBeEnabled()
  })

  testOnTasksView(
    'a conversion that cannot complete leaves the line a plain checkbox',
    async ({ app, page }) => {
      // Inbox cannot be deleted. Let the editor learn a disposable +project before it disappears.
      const name = 'E2eMissingProject'
      const projectId = await createTaskProject(page, name)
      await page.getByRole('combobox', { name: 'Select project' }).click()
      const option = page.getByRole('option', { name })
      await expect(option).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(option).toHaveCount(0)

      await invokeTest(app, 'e2e_delete_fixture_project', { projectId })
      const refused = await invoke<{ success: boolean; error: string }>(page, 'tasks_create', {
        input: { projectId, title: 'Missing project probe' }
      })
      expect(refused.success).toBe(false)
      expect(refused.error).toBe('errors:task.projectMissing')

      const lines = ['Buy milk', 'Call the plumber', 'Renew passport']
      const body = lines.map((line, i) => `- [${i === 1 ? 'x' : ' '}] ${line} +${name}`).join('\n')
      await seedAndOpenNote(page, 'Groceries without a home', body)

      await expect(page.locator(TASK_BLOCK)).toHaveCount(0)
      expect(await page.locator(TASK_ROW).count()).toBe(0)
      expect(await page.locator(INERT_TASK_ROW).count()).toBe(0)
      const items = page.locator(CHECKLIST_ITEM)
      await expect(items).toHaveCount(3)
      for (const [i, line] of lines.entries()) {
        const item = items.nth(i)
        await expect(item).toContainText(`${line} +${name}`)
        const box = item.locator('input[type="checkbox"]')
        await expect(box).toBeVisible()
        if (i === 1) await expect(box).toBeChecked()
        else await expect(box).not.toBeChecked()
      }
    }
  )
})

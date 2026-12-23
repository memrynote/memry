// A task block in a note opens the task detail drawer in place: the note tab stays active, edits
// in the drawer reach the block live, Esc closes it, and the drawer's Open in Tasks button still
// reaches the Tasks page. Ported from Electron's `note-task-drawer.e2e.ts` (Step 21, #3538).
import { openNewNote, setBlocks } from '../../harness/editor'
import { NOTE_EDITOR } from '../../harness/notes'
import { expect } from '../../harness/test'
import { TASK_BLOCK, createTaskInDb, listTasks, test } from './task-specs'

const DRAWER_SELECTOR = 'aside[aria-label="Task details"][data-state="open"]'
const OPEN_IN_PANEL = '[title="Open in task panel"]'

test.describe('Note task block detail drawer', () => {
  test('opens in place, edits live, closes on Esc, and still reaches Tasks', async ({ page }) => {
    const title = `Drawer task ${Date.now()}`
    await openNewNote(page, `Drawer Note ${Date.now()}`)
    const taskId = await createTaskInDb(page, title)
    await page.locator(NOTE_EDITOR).first().waitFor({ state: 'visible', timeout: 8000 })
    await setBlocks(page, [
      {
        type: 'heading',
        props: { level: 2 },
        content: [{ type: 'text', text: 'Plan', styles: {} }]
      },
      {
        type: 'taskBlock',
        props: { taskId, title, checked: false, parentTaskId: '' }
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'after', styles: {} }] }
    ])

    const block = page.locator(TASK_BLOCK).first()
    // A freshly inserted block opens in title edit; the arrow is live either way.
    await expect(block.locator(OPEN_IN_PANEL)).toHaveCount(1, { timeout: 8000 })

    await block.hover()
    await block.locator(OPEN_IN_PANEL).click()

    const drawer = page.locator(DRAWER_SELECTOR)
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(title)
    await expect(page.locator(NOTE_EDITOR).first()).toBeVisible()

    // The note's outline rail shares the drawer's edge; the drawer must be on top.
    const outline = await page.locator('.outline-indicator').boundingBox()
    expect(outline).not.toBeNull()
    const drawerOnTop = await page.evaluate(
      ({ x, y }: { x: number; y: number }) =>
        !!document.elementFromPoint(x, y)?.closest('aside[aria-label="Task details"]'),
      { x: outline!.x + outline!.width / 2, y: outline!.y + outline!.height / 2 }
    )
    expect(drawerOnTop).toBe(true)

    const renamed = `${title} renamed`
    await drawer.getByRole('textbox', { name: 'Task name' }).fill(renamed)
    await expect(block.locator('[data-task-title-trigger]')).toHaveText(renamed, { timeout: 8000 })

    await drawer.getByRole('button', { name: 'Add sub-issue' }).click()
    const subIssueInput = drawer.getByRole('textbox', { name: 'Add sub-issue…' })
    await subIssueInput.fill('Drawer subtask')
    await subIssueInput.press('Enter')
    await expect
      .poll(
        async () =>
          (await listTasks(page))
            .filter((task) => task.parentId === taskId)
            .map((task) => task.title),
        { timeout: 8000 }
      )
      .toContain('Drawer subtask')
    await expect(drawer.getByText('Drawer subtask')).toBeVisible()

    // The first Esc leaves the sub-issue input, the next one closes the drawer.
    await page.keyboard.press('Escape')
    if ((await drawer.count()) > 0) await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)

    await block.hover()
    await block.locator(OPEN_IN_PANEL).click()
    await expect(drawer).toBeVisible()
    await drawer.getByRole('button', { name: 'Open in Tasks' }).click()
    await expect(page.locator(DRAWER_SELECTOR)).toBeVisible()
    await expect(
      page.locator(DRAWER_SELECTOR).getByRole('textbox', { name: 'Task name' })
    ).toHaveValue(renamed)
  })
})

// A draft task block (no task row, `taskId: ''`) stays clickable after its title input blurs,
// ported from Electron's `task-block-empty-title.e2e.ts` (Step 21, #3538). The read-only span had
// no fallback content, so an empty title collapsed to zero width and the block could not be
// clicked back into edit mode. The cases cover the draft's loop: seeded through the editor, a
// visible placeholder after blur, click to edit and save the typed title, and Backspace in the
// empty input removing the block.
import { editorDocument, openNewNote, setBlocks } from '../../harness/editor'
import { NOTE_EDITOR } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { TASK_BLOCK, focusEditor, test } from './task-specs'

/**
 * One draft task block, then a paragraph to click for a blur: the state the renderer enters
 * after Enter on a filled task block.
 */
function seedDraftTaskBlock(page: Page): Promise<void> {
  return setBlocks(page, [
    {
      type: 'taskBlock',
      props: { taskId: '', title: '', checked: false, parentTaskId: '' }
    },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'click-away anchor', styles: {} }]
    }
  ])
}

/** The title prop of the document's first task block. */
async function readFirstTaskBlockTitle(page: Page): Promise<string | null> {
  const block = (await editorDocument(page)).find((candidate) => candidate.type === 'taskBlock')
  return block ? ((block.props?.title as string | undefined) ?? null) : null
}

async function countTaskBlocksInDoc(page: Page): Promise<number> {
  return (await editorDocument(page)).filter((block) => block.type === 'taskBlock').length
}

test.describe('Task block — empty title CRUD', () => {
  test('clicking an empty draft task block re-enters edit mode and saves the typed title', async ({
    page
  }) => {
    // #given — note containing one draft task block + a paragraph anchor
    await openNewNote(page, `Empty Title Test ${Date.now()}`)
    await focusEditor(page)
    await seedDraftTaskBlock(page)

    const taskBlock = page.locator(TASK_BLOCK).first()
    await taskBlock.waitFor({ state: 'visible', timeout: 5000 })

    // The block mounts in title edit and a frame later focuses its input
    // (task-block-renderer.tsx): wait for that focus instead of Electron's 400 ms.
    await expect
      .poll(() =>
        taskBlock
          .locator('input[type="text"]')
          .evaluate((input: HTMLInputElement) => input === document.activeElement)
      )
      .toBe(true)

    // #when — click the paragraph anchor to blur the title input.
    await page.locator(NOTE_EDITOR).first().getByText('click-away anchor').click()

    // #then — the placeholder title button is visible with a real width.
    const placeholder = taskBlock.locator('[data-task-title-trigger]')
    await expect(placeholder).toBeVisible()
    await expect(placeholder).toHaveText(/Task name/)
    const box = await placeholder.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.width).toBeGreaterThan(10)

    // #when — click the placeholder to re-enter edit mode, type, Enter
    await placeholder.click()
    const titleInput = taskBlock.locator('input[type="text"]')
    await expect(titleInput).toBeVisible({ timeout: 2000 })
    await expect(titleInput).toBeFocused()
    await titleInput.fill('Buy milk')
    await titleInput.press('Enter')

    // #then — the first task block carries the typed title, read from the editor document
    // (drafts have no task row).
    await expect.poll(() => readFirstTaskBlockTitle(page)).toBe('Buy milk')
  })

  test('backspace in empty draft input deletes the block (delete path sanity)', async ({
    page
  }) => {
    await openNewNote(page, `Empty Title Delete ${Date.now()}`)
    await focusEditor(page)
    await seedDraftTaskBlock(page)

    const taskBlock = page.locator(TASK_BLOCK).first()
    await taskBlock.waitFor({ state: 'visible', timeout: 5000 })

    // Backspace on the empty title input tears the block down.
    const titleInput = taskBlock.locator('input[type="text"]')
    await expect(titleInput).toBeVisible({ timeout: 2000 })
    await titleInput.focus()
    await page.keyboard.press('Backspace')

    // #then — the task block is gone from the editor doc; a draft has no row to check.
    await expect.poll(() => countTaskBlocksInDoc(page)).toBe(0)
    await expect(page.locator(TASK_BLOCK)).toHaveCount(0)
  })
})

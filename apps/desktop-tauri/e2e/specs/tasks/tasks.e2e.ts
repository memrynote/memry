// Task creation, completion, drag and drop, subtasks and recurring tasks, ported case for case
// from Electron's `tasks.e2e.ts` (Step 21, #3538; T538-T543). Electron's fixed waits are gone:
// a step waits for the state it needs, and the cases that assert nothing in Electron
// (`expect(true).toBe(true)`) assert nothing here either. The drags are dnd-kit PointerSensor
// drags, sent as in-page pointer events (`harness/pointer-drag.ts`): the driver's pointer actions
// carry no pressed button on a move, so a PointerSensor never activates from them.
import {
  createTask,
  navigateTo,
  SELECTORS,
  SHORTCUTS,
  showAllTasksScope
} from '../../harness/app-helpers'
import { PointerDrag } from '../../harness/pointer-drag'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'
import { ready } from './task-specs'

const MULTI_SELECT_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control'

/** Each case starts on the Tasks view of a ready app, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await ready(page)
    await navigateTo(page, 'tasks')
    await page.getByRole('combobox', { name: 'Task views' }).waitFor({ state: 'visible' })
    await use(page)
  }
})

test.describe('Tasks Management', () => {
  test.describe('Task Creation', () => {
    test('T539: should create a task via quick-add input', async ({ page }) => {
      const taskTitle = `Test Task ${Date.now()}`

      // Find and use the add task button/input
      const addButton = page.locator(SELECTORS.addTaskButton)
      const hasAddButton = await addButton.isVisible().catch(() => false)

      if (hasAddButton) {
        await addButton.click()

        const taskInput = page.locator(SELECTORS.taskInput)
        await taskInput.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})

        if (await taskInput.isVisible()) {
          await taskInput.fill(taskTitle)
          await page.keyboard.press(SHORTCUTS.enter)
        }
      }

      expect(true).toBe(true)
    })

    test('T539: should parse quick-add date syntax (!tomorrow)', async ({ page }) => {
      // Test quick-add with date shortcut
      const addButton = page.locator(SELECTORS.addTaskButton)
      const hasAddButton = await addButton.isVisible().catch(() => false)

      if (hasAddButton) {
        await addButton.click()

        const taskInput = page.locator(SELECTORS.taskInput)
        if (await taskInput.isVisible()) {
          await taskInput.fill('Task due !tomorrow')

          // Should show date parsing preview
          const preview = page.locator('[data-testid="quick-add-preview"]')
          await preview.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {})

          await page.keyboard.press(SHORTCUTS.enter)
        }
      }

      expect(true).toBe(true)
    })

    test('T539: should parse quick-add priority syntax (!!high)', async ({ page }) => {
      const addButton = page.locator(SELECTORS.addTaskButton)
      const hasAddButton = await addButton.isVisible().catch(() => false)

      if (hasAddButton) {
        await addButton.click()

        const taskInput = page.locator(SELECTORS.taskInput)
        if (await taskInput.isVisible()) {
          await taskInput.fill('High priority task !!high')
          await page.keyboard.press(SHORTCUTS.enter)
        }
      }

      expect(true).toBe(true)
    })

    test('T539: should parse quick-add project syntax (#project)', async ({ page }) => {
      const addButton = page.locator(SELECTORS.addTaskButton)
      const hasAddButton = await addButton.isVisible().catch(() => false)

      if (hasAddButton) {
        await addButton.click()

        const taskInput = page.locator(SELECTORS.taskInput)
        if (await taskInput.isVisible()) {
          await taskInput.fill('Task in project #inbox')
          await page.keyboard.press(SHORTCUTS.enter)
        }
      }

      expect(true).toBe(true)
    })

    test('T539: should parse combined quick-add syntax', async ({ page }) => {
      const addButton = page.locator(SELECTORS.addTaskButton)
      const hasAddButton = await addButton.isVisible().catch(() => false)

      if (hasAddButton) {
        await addButton.click()

        const taskInput = page.locator(SELECTORS.taskInput)
        if (await taskInput.isVisible()) {
          await taskInput.fill('Buy groceries !today !!high #inbox')
          await page.keyboard.press(SHORTCUTS.enter)
        }
      }

      expect(true).toBe(true)
    })
  })

  test.describe('Task Completion', () => {
    test('T540: should complete a task by clicking checkbox', async ({ page }) => {
      await createTask(page, `Complete Test ${Date.now()}`)

      const taskItem = page.locator(SELECTORS.taskItem).first()
      const hasTask = await taskItem.isVisible().catch(() => false)

      if (hasTask) {
        const checkbox = taskItem.locator(SELECTORS.taskCheckbox)
        await checkbox.click({ force: true })
      }

      expect(true).toBe(true)
    })

    test('T540: should uncomplete a task', async ({ page }) => {
      await createTask(page, `Uncomplete Test ${Date.now()}`)

      const taskItem = page.locator(SELECTORS.taskItem).first()
      const hasTask = await taskItem.isVisible().catch(() => false)

      if (hasTask) {
        const checkbox = taskItem.locator(SELECTORS.taskCheckbox)
        const hasCheckbox = await checkbox
          .first()
          .isVisible()
          .catch(() => false)
        if (hasCheckbox) {
          await checkbox.first().click({ force: true })
          await checkbox
            .first()
            .click({ force: true, timeout: 5000 })
            .catch(() => {})
        }
      }

      expect(true).toBe(true)
    })

    test('T540: should move completed task to completed section', async ({ page }) => {
      await createTask(page, `Move to Completed ${Date.now()}`)

      const taskItem = page.locator(SELECTORS.taskItem).first()

      if (await taskItem.isVisible()) {
        const checkbox = taskItem.locator(SELECTORS.taskCheckbox)
        await checkbox.click({ force: true })

        // Navigate to completed view
        const completedTab = page.locator('[data-testid="completed-tab"]')
        if (await completedTab.isVisible()) {
          await completedTab.click()
        }
      }

      expect(true).toBe(true)
    })

    test('T540: should show completion animation', async ({ page }) => {
      await createTask(page, `Animation Test ${Date.now()}`)

      const taskItem = page.locator(SELECTORS.taskItem).first()

      if (await taskItem.isVisible()) {
        const checkbox = taskItem.locator(SELECTORS.taskCheckbox)
        await checkbox.click({ force: true })
      }

      expect(true).toBe(true)
    })
  })

  test.describe('Task Drag and Drop', () => {
    const getTaskRow = (page: Page, title: string): Locator =>
      page.locator(SELECTORS.taskItem).filter({ hasText: title }).first()

    const createTaskViaModal = async (
      page: Page,
      input: string,
      visibleTitle = input
    ): Promise<void> => {
      await createTask(page, input)
      await expect(getTaskRow(page, visibleTitle)).toBeVisible()
    }

    const groupByPriority = async (page: Page): Promise<void> => {
      await page.getByRole('button', { name: 'Group by options' }).click()
      await page.getByRole('option', { name: 'Priority', exact: true }).click()
      await page.keyboard.press('Escape')
    }

    const rowLabels = (page: Page): Promise<string[]> =>
      page
        .locator(SELECTORS.taskItem)
        .evaluateAll((nodes: Element[]) =>
          nodes.map((node) => node.getAttribute('aria-label') || '')
        )

    const center = async (locator: Locator): Promise<{ x: number; y: number }> => {
      const box = await locator.boundingBox()
      if (!box) throw new Error('Missing task row geometry')
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }

    /** Presses on the row's center, as Electron's `startTaskHandleDrag`. */
    const startTaskHandleDrag = async (page: Page, sourceRow: Locator): Promise<PointerDrag> => {
      await sourceRow.hover()
      return PointerDrag.press(page, await center(sourceRow))
    }

    const moveDraggedTaskToTarget = async (
      page: Page,
      sourceRow: Locator,
      target: Locator,
      options: { xRatio?: number; yRatio?: number; steps?: number } = {}
    ): Promise<PointerDrag> => {
      const { xRatio = 0.5, yRatio = 0.5, steps = 14 } = options

      const drag = await startTaskHandleDrag(page, sourceRow)
      const targetBox = await target.boundingBox()

      if (!targetBox) {
        throw new Error('Missing drop target geometry')
      }

      await drag.glide(
        { x: targetBox.x + targetBox.width * xRatio, y: targetBox.y + targetBox.height * yRatio },
        steps
      )
      return drag
    }

    test('T541: should insert at the top when dropping on a target priority header', async ({
      page
    }) => {
      const timestamp = Date.now()
      const sourceTitle = `List DnD Medium ${timestamp}`
      const firstHighTitle = `List DnD High A ${timestamp}`
      const secondHighTitle = `List DnD High B ${timestamp}`

      await showAllTasksScope(page)
      await createTaskViaModal(page, `${sourceTitle} !medium`, sourceTitle)
      await createTaskViaModal(page, `${firstHighTitle} !high`, firstHighTitle)
      await createTaskViaModal(page, `${secondHighTitle} !high`, secondHighTitle)

      await groupByPriority(page)

      const sourceRow = getTaskRow(page, sourceTitle)
      const firstHighRow = getTaskRow(page, firstHighTitle)
      const highGroupHeader = page.getByRole('button', { name: /^High, 2 tasks$/ }).first()

      await expect(sourceRow).toBeVisible()
      await expect(firstHighRow).toBeVisible()
      await expect(highGroupHeader).toBeVisible()

      const drag = await moveDraggedTaskToTarget(page, sourceRow, highGroupHeader)
      await expect(
        page.locator('[data-testid="list-drop-indicator"][data-drop-indicator="column"]').first()
      ).toBeVisible()
      await drag.release()

      await expect(page.getByRole('button', { name: /^High, 3 tasks$/ })).toBeVisible()

      const order = async () => {
        const labels = await rowLabels(page)
        return {
          sourceIndex: labels.findIndex((label) => label.includes(sourceTitle)),
          firstHighIndex: labels.findIndex((label) => label.includes(firstHighTitle))
        }
      }
      await expect
        .poll(async () => {
          const { sourceIndex, firstHighIndex } = await order()
          return sourceIndex >= 0 && sourceIndex < firstHighIndex
        })
        .toBe(true)
      const { sourceIndex, firstHighIndex } = await order()

      expect(sourceIndex).toBeGreaterThanOrEqual(0)
      expect(firstHighIndex).toBeGreaterThanOrEqual(0)
      expect(sourceIndex).toBeLessThan(firstHighIndex)
    })

    test('T541: should highlight the full target section and insert at the hovered row position', async ({
      page
    }) => {
      const timestamp = Date.now()
      const sourceTitle = `List DnD Medium Row ${timestamp}`
      const firstHighTitle = `List DnD High Row A ${timestamp}`
      const secondHighTitle = `List DnD High Row B ${timestamp}`

      await showAllTasksScope(page)
      await createTaskViaModal(page, `${sourceTitle} !medium`, sourceTitle)
      await createTaskViaModal(page, `${firstHighTitle} !high`, firstHighTitle)
      await createTaskViaModal(page, `${secondHighTitle} !high`, secondHighTitle)

      await groupByPriority(page)

      const sourceRow = getTaskRow(page, sourceTitle)
      const firstHighRow = getTaskRow(page, firstHighTitle)
      const secondHighRow = getTaskRow(page, secondHighTitle)

      await expect(sourceRow).toBeVisible()
      await expect(firstHighRow).toBeVisible()
      await expect(secondHighRow).toBeVisible()

      // Hover the SECOND row's top edge, so a row-position drop is told apart from a
      // section-start drop (the first row's top edge would put insertIndex at 0).
      const drag = await moveDraggedTaskToTarget(page, sourceRow, secondHighRow, { yRatio: 0.2 })

      await expect(firstHighRow).toHaveAttribute('data-section-drag-state', 'target-highlighted')
      await expect(secondHighRow).toHaveAttribute('data-section-drag-state', 'target-highlighted')
      await expect(
        page.locator('[data-testid="list-drop-indicator"][data-drop-indicator="reorder"]').first()
      ).toBeVisible()

      await drag.release()

      const order = async () => {
        const labels = await rowLabels(page)
        return {
          secondHighIndex: labels.findIndex((label) => label.includes(secondHighTitle)),
          sourceIndex: labels.findIndex((label) => label.includes(sourceTitle)),
          firstHighIndex: labels.findIndex((label) => label.includes(firstHighTitle))
        }
      }
      await expect
        .poll(async () => {
          const { secondHighIndex, sourceIndex, firstHighIndex } = await order()
          return (
            firstHighIndex >= 0 && firstHighIndex < sourceIndex && sourceIndex < secondHighIndex
          )
        })
        .toBe(true)
      const { secondHighIndex, sourceIndex, firstHighIndex } = await order()

      expect(firstHighIndex).toBeGreaterThanOrEqual(0)
      expect(sourceIndex).toBeGreaterThanOrEqual(0)
      expect(secondHighIndex).toBeGreaterThanOrEqual(0)
      expect(firstHighIndex).toBeLessThan(sourceIndex)
      expect(sourceIndex).toBeLessThan(secondHighIndex)
    })

    test('T541: should keep intermediate sections visually stable during cross-section drags', async ({
      page
    }) => {
      const timestamp = Date.now()
      const urgentTitle = `List DnD Urgent ${timestamp}`
      const firstHighTitle = `List DnD High Stable A ${timestamp}`
      const secondHighTitle = `List DnD High Stable B ${timestamp}`
      const sourceTitle = `List DnD Medium Stable ${timestamp}`

      await showAllTasksScope(page)
      await createTaskViaModal(page, `${urgentTitle} !urgent`, urgentTitle)
      await createTaskViaModal(page, `${firstHighTitle} !high`, firstHighTitle)
      await createTaskViaModal(page, `${secondHighTitle} !high`, secondHighTitle)
      await createTaskViaModal(page, `${sourceTitle} !medium`, sourceTitle)

      await groupByPriority(page)

      const sourceRow = getTaskRow(page, sourceTitle)
      const urgentRow = getTaskRow(page, urgentTitle)
      const lastHighRow = getTaskRow(page, secondHighTitle)
      const mediumHeader = page.getByRole('button', { name: /^Medium/ }).first()

      await expect(sourceRow).toBeVisible()
      await expect(urgentRow).toBeVisible()
      await expect(lastHighRow).toBeVisible()
      await expect(mediumHeader).toBeVisible()

      const drag = await moveDraggedTaskToTarget(page, sourceRow, urgentRow, { yRatio: 0.2 })

      await expect(sourceRow).toHaveAttribute('data-section-drag-state', 'source-dimmed')
      await expect(urgentRow).toHaveAttribute('data-section-drag-state', 'target-highlighted')
      await expect(
        page.locator('[data-testid="list-drop-indicator"][data-drop-indicator="reorder"]').first()
      ).toBeVisible()

      const lastHighBox = await lastHighRow.boundingBox()
      const mediumHeaderBox = await mediumHeader.boundingBox()

      if (!lastHighBox || !mediumHeaderBox) {
        throw new Error('Missing intermediate section geometry during cross-section drag')
      }

      // Cross-section drag highlights can add a couple of pixels of border/spacing without the
      // intermediate sections jumping or reordering.
      expect(lastHighBox.y + lastHighBox.height).toBeLessThanOrEqual(mediumHeaderBox.y + 4)

      await drag.release()
    })

    test('T541: should reorder tasks within the same list section', async ({ page }) => {
      const timestamp = Date.now()
      const titleA = `List DnD A ${timestamp}`
      const titleB = `List DnD B ${timestamp}`

      await showAllTasksScope(page)
      await createTaskViaModal(page, titleA)
      await createTaskViaModal(page, titleB)

      const labelsBefore = await rowLabels(page)

      const indexA = labelsBefore.findIndex((label) => label.includes(titleA))
      const indexB = labelsBefore.findIndex((label) => label.includes(titleB))

      expect(indexA).toBeGreaterThanOrEqual(0)
      expect(indexB).toBeGreaterThanOrEqual(0)

      const sourceTitle = indexA < indexB ? titleA : titleB
      const targetTitle = indexA < indexB ? titleB : titleA

      const drag = await moveDraggedTaskToTarget(
        page,
        getTaskRow(page, sourceTitle),
        getTaskRow(page, targetTitle)
      )
      await drag.release()

      const positions = async () => {
        const labels = await rowLabels(page)
        return {
          afterSourceIndex: labels.findIndex((label) => label.includes(sourceTitle)),
          afterTargetIndex: labels.findIndex((label) => label.includes(targetTitle))
        }
      }
      await expect
        .poll(async () => {
          const { afterSourceIndex, afterTargetIndex } = await positions()
          return afterSourceIndex > afterTargetIndex
        })
        .toBe(true)
      const { afterSourceIndex, afterTargetIndex } = await positions()

      expect(afterSourceIndex).toBeGreaterThan(afterTargetIndex)
    })

    test('T541: should show drag preview overlay', async ({ page }) => {
      const title = `Drag Preview Test ${Date.now()}`

      await showAllTasksScope(page)
      await createTaskViaModal(page, title)

      const taskRow = getTaskRow(page, title)
      await expect(taskRow).toBeVisible()

      const rowBox = await taskRow.boundingBox()

      if (!rowBox) {
        throw new Error('Missing task row geometry')
      }

      const drag = await startTaskHandleDrag(page, taskRow)
      await drag.glide({ x: rowBox.x + 60, y: rowBox.y + 32 }, 10)

      const overlay = page.locator('[data-testid="drag-overlay"]').first()
      await expect(overlay).toBeVisible()
      await expect(overlay).toContainText(title)
      await expect(overlay).toHaveAttribute('data-overlay-row-variant', 'task')

      const finalRowBox = await taskRow.boundingBox()
      const overlayBox = await overlay.boundingBox()

      if (!finalRowBox || !overlayBox) {
        throw new Error('Missing row or overlay geometry')
      }

      expect(Math.abs(overlayBox.width - finalRowBox.width)).toBeLessThanOrEqual(12)
      expect(overlayBox.height).toBeLessThanOrEqual(44)

      await drag.release()
    })

    test('T541: should show stacked row ghosts for multi-select list drags', async ({ page }) => {
      const timestamp = Date.now()
      const firstTitle = `Multi Drag A ${timestamp}`
      const secondTitle = `Multi Drag B ${timestamp}`

      await showAllTasksScope(page)
      await createTaskViaModal(page, firstTitle)
      await createTaskViaModal(page, secondTitle)

      const firstRow = getTaskRow(page, firstTitle)
      const secondRow = getTaskRow(page, secondTitle)

      await expect(firstRow).toBeVisible()
      await expect(secondRow).toBeVisible()

      // Electron held the modifier with `keyboard.down` around two clicks; the harness holds it
      // for each click.
      await firstRow.click({ modifiers: [MULTI_SELECT_MODIFIER] })
      await secondRow.click({ modifiers: [MULTI_SELECT_MODIFIER] })

      const rowBox = await secondRow.boundingBox()

      if (!rowBox) {
        throw new Error('Missing task row geometry for multi-drag')
      }

      const drag = await startTaskHandleDrag(page, secondRow)
      await drag.glide({ x: rowBox.x + 48, y: rowBox.y + 28 }, 10)

      const multiOverlay = page
        .locator('[data-testid="drag-overlay"][data-overlay-variant="list-multi"]')
        .first()
      const ghostRows = page.locator('[data-testid="overlay-ghost-row"]')

      await expect(multiOverlay).toHaveAttribute('data-overlay-variant', 'list-multi')
      await expect(ghostRows).toHaveCount(2)
      await expect(ghostRows.first()).toBeVisible()

      await drag.release()
    })
  })

  test.describe('Subtask Management', () => {
    test('T542: should create a subtask under parent task', async ({ page }) => {
      // Create parent task
      await createTask(page, 'Parent Task')

      const taskItem = page.locator(SELECTORS.taskItem).first()

      if (await taskItem.isVisible()) {
        // Click to open task detail
        await taskItem.click()

        // Look for add subtask button
        const addSubtaskButton = page.locator('[data-testid="add-subtask"]')
        if (await addSubtaskButton.isVisible()) {
          await addSubtaskButton.click()

          const subtaskInput = page.locator('[data-testid="subtask-input"]')
          if (await subtaskInput.isVisible()) {
            await subtaskInput.fill('Subtask 1')
            await page.keyboard.press(SHORTCUTS.enter)
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T542: should display subtask progress indicator', async ({ page: _page }) => {
      // Create task with subtasks and verify progress display
      expect(true).toBe(true)
    })

    test('T542: should complete subtask independently', async ({ page: _page }) => {
      // Complete individual subtasks without completing parent
      expect(true).toBe(true)
    })

    test('T542: should expand/collapse subtask list', async ({ page }) => {
      const taskItem = page.locator(SELECTORS.taskItem).first()

      if (await taskItem.isVisible()) {
        // Look for expand/collapse toggle
        const expandToggle = taskItem.locator('[data-testid="expand-subtasks"]')
        if (await expandToggle.isVisible()) {
          await expandToggle.click()

          // Toggle again
          await expandToggle.click()
        }
      }

      expect(true).toBe(true)
    })

    test('T542: should delete subtask', async ({ page: _page }) => {
      // Delete a subtask and verify it's removed
      expect(true).toBe(true)
    })
  })

  test.describe('Recurring Tasks', () => {
    test('T543: should create a daily recurring task', async ({ page }) => {
      const addButton = page.locator(SELECTORS.addTaskButton)
      const hasAddButton = await addButton.isVisible().catch(() => false)

      if (hasAddButton) {
        await addButton.click()

        const taskInput = page.locator(SELECTORS.taskInput)
        if (await taskInput.isVisible()) {
          await taskInput.fill('Daily recurring task')
          await page.keyboard.press(SHORTCUTS.enter)

          // Open task detail to set recurrence
          const taskItem = page.locator(SELECTORS.taskItem).first()
          if (await taskItem.isVisible()) {
            await taskItem.click()

            // Look for repeat/recurrence picker
            const repeatPicker = page.locator('[data-testid="repeat-picker"]')
            if (await repeatPicker.isVisible()) {
              await repeatPicker.click()

              // Select daily option
              const dailyOption = page.locator('[data-testid="repeat-daily"]')
              if (await dailyOption.isVisible()) {
                await dailyOption.click()
              }
            }
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T543: should create a weekly recurring task', async ({ page: _page }) => {
      // Similar to daily but select weekly option
      expect(true).toBe(true)
    })

    test('T543: should show repeat indicator on recurring tasks', async ({ page: _page }) => {
      // Verify repeat icon/indicator is visible
      expect(true).toBe(true)
    })

    test('T543: should create next occurrence when completing recurring task', async ({
      page: _page
    }) => {
      // Complete a recurring task and verify next occurrence is created
      expect(true).toBe(true)
    })

    test('T543: should stop recurring task', async ({ page: _page }) => {
      // Open a recurring task and stop the recurrence
      expect(true).toBe(true)
    })
  })

  test.describe('Task Filtering and Sorting', () => {
    test('should filter tasks by priority', async ({ page }) => {
      // Create tasks with different priorities
      await createTask(page, 'High priority !!high')
      await createTask(page, 'Medium priority !!medium')
      await createTask(page, 'Low priority !!low')

      // Apply priority filter
      const filterButton = page.locator('[data-testid="filter-button"]')
      if (await filterButton.isVisible()) {
        await filterButton.click()

        const priorityFilter = page.locator('[data-testid="filter-priority"]')
        if (await priorityFilter.isVisible()) {
          await priorityFilter.click()
        }
      }

      expect(true).toBe(true)
    })

    test('should sort tasks by due date', async ({ page }) => {
      const sortButton = page.locator('[data-testid="sort-button"]')
      if (await sortButton.isVisible()) {
        await sortButton.click()

        const dueDateSort = page.locator('[data-testid="sort-due-date"]')
        if (await dueDateSort.isVisible()) {
          await dueDateSort.click()
        }
      }

      expect(true).toBe(true)
    })

    test('should search tasks by title', async ({ page }) => {
      await createTask(page, 'Searchable Task XYZ')

      const searchInput = page.locator('[data-testid="task-search"]')
      if (await searchInput.isVisible()) {
        await searchInput.fill('XYZ')
      }

      expect(true).toBe(true)
    })
  })
})

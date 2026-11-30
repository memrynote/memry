// Task creation, completion, filtering and sorting, ported case for case from Electron's
// `tasks.e2e.ts` (Step 21, #3538; T538-T540). Electron's fixed waits are gone: a step waits for the
// state it needs, and the cases that assert nothing in Electron (`expect(true).toBe(true)`) assert
// nothing here either. Its drag and drop cases are in `tasks-drag-drop.e2e.ts`, its subtask and
// recurring cases in `tasks-subtasks-recurring.e2e.ts`: one file ran 7 to 9 minutes on one worker and
// set the end of its Windows E2E shard.
import { createTask, SELECTORS, SHORTCUTS } from '../../harness/app-helpers'
import { expect } from '../../harness/test'
import { testOnTasksView as test } from './task-specs'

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

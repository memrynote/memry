// Cross-feature flows, ported case for case from Electron's `integration.e2e.ts` (Step 27, #3544;
// T557-T560). Electron's fixed waits are gone, and the cases that assert nothing in Electron
// (`expect(true).toBe(true)`) assert nothing here either.
import {
  closeModal,
  createNote,
  createTask,
  navigateTo,
  search,
  SELECTORS,
  SHORTCUTS
} from '../../harness/app-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { test } from '../tasks/task-specs'

/** Electron's `navigateTo(page, 'inbox')` and its fixed wait: the Inbox view, once it shows. */
async function openInbox(page: Page): Promise<void> {
  await navigateTo(page, 'inbox')
  await page
    .locator(SELECTORS.captureInput)
    .first()
    .waitFor({ state: 'visible' })
    .catch(() => {})
}

test.describe('Cross-Feature Integration', () => {
  test.describe('Inbox to Note Conversion', () => {
    test('T558: should convert inbox item to new note', async ({
      page,
      testVaultPath: _testVaultPath
    }) => {
      // Navigate to inbox
      await openInbox(page)

      // Capture an item
      const captureInput = page.locator(SELECTORS.captureInput)
      if (await captureInput.isVisible()) {
        const uniqueContent = `Convert to note test ${Date.now()}`
        await captureInput.fill(uniqueContent)
        await page.keyboard.press(SHORTCUTS.enter)

        // Find the inbox item
        const inboxItem = page.locator(SELECTORS.inboxItem).first()
        if (await inboxItem.isVisible()) {
          // Look for convert to note action
          const convertButton = inboxItem.locator('[data-testid="convert-to-note"]')
          if (await convertButton.isVisible()) {
            await convertButton.click()

            // Should navigate to new note or show conversion dialog
            const noteTitle = page.locator(SELECTORS.noteTitle)
            await noteTitle.isVisible().catch(() => false)
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T558: should preserve content when converting', async ({ page }) => {
      await openInbox(page)

      const captureInput = page.locator(SELECTORS.captureInput)
      if (await captureInput.isVisible()) {
        const testContent = 'Content to preserve during conversion'
        await captureInput.fill(testContent)
        await page.keyboard.press(SHORTCUTS.enter)

        const inboxItem = page.locator(SELECTORS.inboxItem).first()
        if (await inboxItem.isVisible()) {
          const convertButton = inboxItem.locator('[data-testid="convert-to-note"]')
          if (await convertButton.isVisible()) {
            await convertButton.click()

            // Verify content is in the new note
            const noteEditor = page.locator(SELECTORS.noteEditor)
            if (await noteEditor.isVisible()) {
              await noteEditor.textContent()
              // Content should be preserved
            }
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T558: should remove item from inbox after conversion', async ({ page }) => {
      await openInbox(page)

      // Get initial count
      await page.locator(SELECTORS.inboxItem).count()

      const captureInput = page.locator(SELECTORS.captureInput)
      if (await captureInput.isVisible()) {
        await captureInput.fill('Will be removed after conversion')
        await page.keyboard.press(SHORTCUTS.enter)

        const inboxItem = page.locator(SELECTORS.inboxItem).first()
        if (await inboxItem.isVisible()) {
          const convertButton = inboxItem.locator('[data-testid="convert-to-note"]')
          if (await convertButton.isVisible()) {
            await convertButton.click()

            // Navigate back to inbox
            await openInbox(page)

            // Count should be back to initial
            await page.locator(SELECTORS.inboxItem).count()
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T558: should link to existing note instead of converting', async ({ page }) => {
      // First create a note to link to
      const existingNoteTitle = `Existing Note ${Date.now()}`
      await createNote(page, existingNoteTitle, 'This is an existing note.')

      // Navigate to inbox and capture
      await openInbox(page)

      const captureInput = page.locator(SELECTORS.captureInput)
      if (await captureInput.isVisible()) {
        await captureInput.fill('Link to existing note')
        await page.keyboard.press(SHORTCUTS.enter)

        const inboxItem = page.locator(SELECTORS.inboxItem).first()
        if (await inboxItem.isVisible()) {
          const linkButton = inboxItem.locator('[data-testid="link-to-note"]')
          if (await linkButton.isVisible()) {
            await linkButton.click()

            // Should show note selection
            const noteSelector = page.locator('[data-testid="note-selector"]')
            if (await noteSelector.isVisible()) {
              // Select the existing note
              const noteOption = noteSelector.locator(`text=${existingNoteTitle}`)
              if (await noteOption.isVisible()) {
                await noteOption.click()
              }
            }
          }
        }
      }

      expect(true).toBe(true)
    })
  })

  test.describe('Task Note Linking', () => {
    test('T559: should link task to note', async ({ page }) => {
      // Create a note first
      const noteTitle = `Task Link Target ${Date.now()}`
      await createNote(page, noteTitle, 'This note will be linked to a task.')

      // Navigate to tasks
      await navigateTo(page, 'tasks')

      // Create a task
      await createTask(page, 'Task to link')

      // Open task detail
      const taskItem = page.locator(SELECTORS.taskItem).first()
      if (await taskItem.isVisible()) {
        await taskItem.click()

        // Look for link to note option
        const linkNoteButton = page.locator('[data-testid="link-note-to-task"]')
        if (await linkNoteButton.isVisible()) {
          await linkNoteButton.click()

          // Search for and select the note
          const noteSearchInput = page.locator('[data-testid="note-search"]')
          if (await noteSearchInput.isVisible()) {
            await noteSearchInput.fill(noteTitle)

            const noteResult = page.locator(`[data-testid="note-result"]:has-text("${noteTitle}")`)
            if (await noteResult.isVisible()) {
              await noteResult.click()
            }
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T559: should show linked tasks in note', async ({ page }) => {
      // After linking, verify note shows the linked task
      const linkedTasksSection = page.locator('[data-testid="linked-tasks"]')
      await linkedTasksSection.isVisible().catch(() => false)

      expect(true).toBe(true)
    })

    test('T559: should navigate from task to linked note', async ({ page }) => {
      await navigateTo(page, 'tasks')

      const taskItem = page.locator(SELECTORS.taskItem).first()
      if (await taskItem.isVisible()) {
        await taskItem.click()

        // Look for linked note
        const linkedNote = page.locator('[data-testid="linked-note"]').first()
        if (await linkedNote.isVisible()) {
          await linkedNote.click()

          // Should navigate to the note
        }
      }

      expect(true).toBe(true)
    })

    test('T559: should navigate from note to linked task', async ({ page }) => {
      // Open a note that has linked tasks
      const linkedTasksSection = page.locator('[data-testid="linked-tasks"]')
      if (await linkedTasksSection.isVisible()) {
        const taskLink = linkedTasksSection.locator('[data-testid="task-link"]').first()
        if (await taskLink.isVisible()) {
          await taskLink.click()

          // Should navigate to task or open task detail
        }
      }

      expect(true).toBe(true)
    })

    test('T559: should unlink task from note', async ({ page }) => {
      await navigateTo(page, 'tasks')

      const taskItem = page.locator(SELECTORS.taskItem).first()
      if (await taskItem.isVisible()) {
        await taskItem.click()

        const linkedNote = page.locator('[data-testid="linked-note"]').first()
        if (await linkedNote.isVisible()) {
          // Hover to show unlink button
          await linkedNote.hover()
          const unlinkButton = linkedNote.locator('[data-testid="unlink-note"]')
          if (await unlinkButton.isVisible()) {
            await unlinkButton.click()
          }
        }
      }

      expect(true).toBe(true)
    })
  })

  test.describe('Reminder Notification Flow', () => {
    test('T560: should create reminder for note', async ({ page }) => {
      // Create a note
      await createNote(page, 'Note with Reminder', 'Reminder test content')

      // Look for reminder button
      const reminderButton = page.locator('[data-testid="add-reminder"]')
      if (await reminderButton.isVisible()) {
        await reminderButton.click()

        // Set reminder time
        const reminderPicker = page.locator('[data-testid="reminder-picker"]')
        if (await reminderPicker.isVisible()) {
          // Select a quick option like "In 1 hour"
          const quickOption = page.locator('[data-testid="reminder-1hour"]')
          if (await quickOption.isVisible()) {
            await quickOption.click()
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T560: should create reminder for task', async ({ page }) => {
      await navigateTo(page, 'tasks')

      await createTask(page, 'Task with Reminder')

      const taskItem = page.locator(SELECTORS.taskItem).first()
      if (await taskItem.isVisible()) {
        await taskItem.click()

        const reminderButton = page.locator('[data-testid="task-reminder"]')
        if (await reminderButton.isVisible()) {
          await reminderButton.click()
        }
      }

      expect(true).toBe(true)
    })

    test('T560: should show reminder indicator', async ({ page }) => {
      // Verify items with reminders show indicator
      const reminderIndicator = page.locator('[data-testid="reminder-indicator"]')
      await reminderIndicator.isVisible().catch(() => false)

      expect(true).toBe(true)
    })

    test('T560: should snooze reminder', async ({ page }) => {
      // Open an item with a reminder
      const reminderIndicator = page.locator('[data-testid="reminder-indicator"]').first()
      if (await reminderIndicator.isVisible()) {
        await reminderIndicator.click()

        const snoozeButton = page.locator('[data-testid="snooze-reminder"]')
        if (await snoozeButton.isVisible()) {
          await snoozeButton.click()

          // Select snooze duration
          const snooze1Hour = page.locator('[data-testid="snooze-1hour"]')
          if (await snooze1Hour.isVisible()) {
            await snooze1Hour.click()
          }
        }
      }

      expect(true).toBe(true)
    })

    test('T560: should dismiss reminder', async ({ page }) => {
      const reminderIndicator = page.locator('[data-testid="reminder-indicator"]').first()
      if (await reminderIndicator.isVisible()) {
        await reminderIndicator.click()

        const dismissButton = page.locator('[data-testid="dismiss-reminder"]')
        if (await dismissButton.isVisible()) {
          await dismissButton.click()
        }
      }

      expect(true).toBe(true)
    })
  })

  test.describe('Additional Integration Flows', () => {
    test('should search across all content types', async ({ page }) => {
      // Create various content types
      await createNote(page, 'Searchable Note', 'Note content here')

      await navigateTo(page, 'tasks')
      await createTask(page, 'Searchable Task')

      // Search for common term
      await search(page, 'Searchable')

      const results = page.locator(SELECTORS.searchResults)
      if (await results.isVisible()) {
        // Should find both note and task
      }

      await closeModal(page)
      expect(true).toBe(true)
    })

    test('should handle wiki-links between notes', async ({ page }) => {
      // Create two notes and link them
      await createNote(page, 'Source Note', 'This links to [[Target Note]]')

      await createNote(page, 'Target Note', 'Referenced by Source Note')

      // Navigate to Target Note and check backlinks
      await search(page, 'Target Note')

      const results = page.locator(SELECTORS.searchResultItem)
      if ((await results.count()) > 0) {
        await results.first().click()

        // Check for backlinks section
        const backlinks = page.locator('[data-testid="backlinks-section"]')
        await backlinks.isVisible().catch(() => false)
      }

      expect(true).toBe(true)
    })

    test('should sync tag changes across items', async ({ page }) => {
      // Create a note with a tag
      await createNote(page, 'Tagged Note', 'Content')

      // Add a tag
      const addTagButton = page.locator('[data-testid="add-tag"]')
      if (await addTagButton.isVisible()) {
        await addTagButton.click()

        const tagInput = page.locator('[data-testid="tag-input"]')
        if (await tagInput.isVisible()) {
          await tagInput.fill('common-tag')
          await page.keyboard.press(SHORTCUTS.enter)
        }
      }

      // Navigate to tasks and add same tag
      await navigateTo(page, 'tasks')
      await createTask(page, 'Tagged Task')

      expect(true).toBe(true)
    })

    test('should handle deep linking between features', async ({ page: _page }) => {
      // Test navigation via deep links (if supported)
      expect(true).toBe(true)
    })

    test('should maintain state when switching views', async ({ page }) => {
      // Create some state in tasks view
      await navigateTo(page, 'tasks')

      // Switch to notes
      await navigateTo(page, 'notes')

      // Switch back to tasks
      await navigateTo(page, 'tasks')

      // State should be preserved (filters, scroll position, etc.)
      expect(true).toBe(true)
    })

    test('should handle concurrent operations', async ({ page }) => {
      // Test multiple operations happening at once
      await createNote(page, 'Concurrent Note 1', 'Content 1')

      expect(true).toBe(true)
    })
  })
})

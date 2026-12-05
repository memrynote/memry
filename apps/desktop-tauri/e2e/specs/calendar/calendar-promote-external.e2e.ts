// Promoting an imported Google event to a Memry event, ported from Electron's
// `tests/e2e/calendar-promote-external.e2e.ts`. Clicking the imported event's chip asks to
// "Edit this event in memrynote?"; confirming copies it into the vault as a linked Memry event,
// archives the mirror and opens the edit popover on the copy. `e2e_seed_calendar_projection`
// seeds today with the imported event (and the task, reminder and snooze the projection merges).
// Electron set the "don't ask again" flag through `window.api.settings.setCalendarGoogleSettings`;
// here it is the `settings_set_group` command of the `calendar.google` group that call reaches.
import type { Page } from '../../harness/pw-compat/page'
import { waitForAppReady } from '../../harness/app-helpers'
import { TEST_TIMEOUT_MS } from '../../harness/budgets'
import { waitForRoomInDay } from '../../harness/day-room'
import { invokeTest } from '../../harness/invoke-test'
import { vaultOpen } from '../../harness/notes'
import { invoke } from '../../harness/vault-commands'
import { expect, test as base } from '../../harness/test'

const IMPORTED_TITLE = 'Imported customer call'

function toIsoDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Each case starts on the seeded day in the Calendar's day view, as Electron's `beforeEach` did. */
const test = base.extend<{ page: Page }>({
  page: async ({ app, page }, use) => {
    await vaultOpen(page)
    await waitForAppReady(page)
    await invokeTest(app, 'e2e_seed_calendar_projection', {
      input: {
        day: toIsoDay(new Date()),
        importedTitle: IMPORTED_TITLE,
        taskTitle: 'Due launch brief',
        reminderTitle: 'Medication reminder',
        snoozeTitle: 'Review investor email'
      }
    })
    await page.getByRole('button', { name: 'Calendar' }).click()
    const calendarPage = page.getByTestId('calendar-page')
    await expect(calendarPage).toBeVisible()
    await calendarPage.getByRole('button', { name: 'Day', exact: true }).click()
    await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'day')
    await use(page)
  }
})

/** The seed's reminder and snooze must not fire, nor midnight move the view, during a case. */
const DAY_ROOM_MS = TEST_TIMEOUT_MS + 2 * 60_000

async function clickImportedChip(page: Page): Promise<void> {
  const chip = page
    .getByTestId('calendar-page')
    .getByRole('button', { name: new RegExp(IMPORTED_TITLE) })
    .first()
  await expect(chip).toBeVisible()
  await chip.click()
}

async function confirmPromote(page: Page): Promise<void> {
  const dialog = page.getByTestId('promote-external-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /Edit in Memry/i }).click()
  await expect(dialog).toBeHidden()
}

test.describe('Calendar promote external event', () => {
  test.beforeEach(async function (this: Mocha.Context) {
    await waitForRoomInDay(DAY_ROOM_MS, (ms) => this.timeout(ms))
  })

  test('#given an imported Google event #when the user clicks it #then the promote confirmation dialog appears', async ({
    page
  }) => {
    await clickImportedChip(page)

    const dialog = page.getByTestId('promote-external-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Edit this event in memrynote?')).toBeVisible()
    await expect(dialog.getByText(/create a linked copy/i)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Edit in Memry/i })).toBeVisible()
  })

  test('#given the promote dialog is open #when the user cancels #then the dialog closes and no edit popover opens', async ({
    page
  }) => {
    await clickImportedChip(page)
    const dialog = page.getByTestId('promote-external-dialog')
    await expect(dialog).toBeVisible()

    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('event-edit-popover')).toHaveCount(0)
    // Nothing was promoted: the imported chip is still on the grid.
    await expect(
      page
        .getByTestId('calendar-page')
        .getByRole('button', { name: new RegExp(IMPORTED_TITLE) })
        .first()
    ).toBeVisible()
  })

  test('#given the user confirms the promote dialog #when promote succeeds #then the edit popover opens pre-filled from the external event', async ({
    page
  }) => {
    await clickImportedChip(page)

    await confirmPromote(page)

    const popover = page.getByTestId('event-edit-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByPlaceholder('New Event')).toHaveValue(IMPORTED_TITLE)
  })

  test('#given promote succeeded and the popover is open #when the user renames and saves #then the new title appears on the calendar', async ({
    page
  }) => {
    const renamed = `Promoted-${Date.now()}`
    await clickImportedChip(page)
    await confirmPromote(page)
    const popover = page.getByTestId('event-edit-popover')
    await expect(popover).toBeVisible()
    await popover.getByPlaceholder('New Event').fill(renamed)

    await popover.getByTestId('event-edit-save').click()

    await expect(popover).toBeHidden()
    await expect(
      page
        .getByTestId('calendar-page')
        .getByRole('button', { name: new RegExp(renamed) })
        .first()
    ).toBeVisible()
  })

  test('#given promoteConfirmDismissed=true and agent consent granted #when the user clicks an imported event #then the dialog is skipped and the edit popover opens directly', async ({
    page
  }) => {
    // Consent too: promotion moves the event into native storage, where the agent reads it
    // regardless of the Google gate, so "don't ask again" holds only while consent is `true`.
    await invoke(page, 'settings_set_group', {
      group: 'calendar.google',
      patch: { promoteConfirmDismissed: true, agentReadEventsConsent: true }
    })

    await clickImportedChip(page)

    await expect(page.getByTestId('promote-external-dialog')).toHaveCount(0)
    const popover = page.getByTestId('event-edit-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByPlaceholder('New Event')).toHaveValue(IMPORTED_TITLE)
  })
})

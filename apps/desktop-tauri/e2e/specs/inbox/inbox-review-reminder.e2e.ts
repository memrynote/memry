// The daily inbox review nudge, ported from Electron's `tests/e2e/inbox-review-reminder.e2e.ts`.
// Electron seeds the capture and the schedule through test hooks; here they go through the
// commands the renderer calls (`inbox_capture_text`, `settings_set_group`), and only the tick at a
// chosen wall clock is a test command (`e2e_force_inbox_review_tick`, `src-tauri/src/e2e/inbox.rs`).
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready } from '../tasks/task-specs'
import type { CaptureResponse } from './inbox-specs'

type App = Parameters<typeof invokeTest>[0]

interface ReviewTick {
  notified: boolean
  count: number
}

/** Switches the reminder on at `time`, as the inbox settings pane does. */
const remindAt = (page: Page, time: string) =>
  invoke(page, 'settings_set_group', {
    group: 'inbox',
    patch: { reviewReminderEnabled: true, reviewReminderTime: time }
  })

/** One review tick at the local wall clock `nowIso`. */
const tickAt = (app: App, nowIso: string) =>
  invokeTest<ReviewTick>(app, 'e2e_force_inbox_review_tick', { nowIso })

test('the review nudge fires once when the inbox has items at the target time', async ({
  app,
  page
}) => {
  await ready(page)
  await remindAt(page, '18:00')
  const response = await invoke<CaptureResponse>(page, 'inbox_capture_text', {
    input: { content: 'Read later' }
  })
  expect(response.success).toBe(true)

  expect((await tickAt(app, '2026-07-17T17:00:00')).notified).toBe(false)
  expect(await tickAt(app, '2026-07-17T18:00:00')).toEqual({ notified: true, count: 1 })

  // `reviewNudge.title` ("Time to review 1 item"), the renderer's toast for `inbox:review-due`.
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: /time to review/i })
  ).toBeVisible()

  // Once per local day.
  expect((await tickAt(app, '2026-07-17T18:30:00')).notified).toBe(false)
})

test('the review nudge stays silent when the inbox is empty', async ({ app, page }) => {
  await ready(page)
  await remindAt(page, '18:00')

  expect((await tickAt(app, '2026-07-17T18:00:00')).notified).toBe(false)
})

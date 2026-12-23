// Snoozing an inbox capture (T548). Electron's `tests/e2e/inbox.e2e.ts:290-377` holds only
// placeholders (`expect(true)`); the behaviour is `snoozeItem` (`main/inbox/snooze.ts:184`) and
// the renderer's `handleSnooze` (`pages/inbox/inbox-list-view.tsx`). Unsnooze has no inbox UI in
// either app (only the calendar popover), so it is not driven here.
import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { restart } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'
import { sleep } from '../../harness/wait'

/** The fields of `inbox:captureText` / `inbox:snooze`'s `CaptureResponse` this spec reads. */
interface CaptureResponse {
  success: boolean
  item: { id: string } | null
  error?: string | null
}

/** The fields of `inbox:getSnoozed`'s `SnoozedItemView` this spec reads. */
interface SnoozedItem {
  id: string
  snoozedUntil: string
}

async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
}

/** Captures `content` as the capture bar does (`inbox:captureText`) and returns its id. */
async function capture(page: Page, content: string): Promise<string> {
  const response = await invoke<CaptureResponse>(page, 'inbox_capture_text', {
    input: { content }
  })
  expect(response.success).toBe(true)
  return response.item!.id
}

const snoozed = (page: Page) => invoke<SnoozedItem[]>(page, 'inbox_get_snoozed')

/** The inbox list row of `id`. */
const row = (page: Page, id: string) => page.locator(`[role="listitem"][data-item-id="${id}"]`)

/** `list.snoozedUntilShort` ("snoozed til {date}"), the row's snooze pill. */
const SNOOZE_PILL = /^snoozed til /

test('a row snoozed from its quick actions leaves the list and shows with snoozed items', async ({
  page
}) => {
  await ready(page)
  const id = await capture(page, 'Snooze me from the row')
  await navigateTo(page, 'inbox')

  const item = row(page, id)
  await expect(item).toBeVisible()
  await item.hover()
  await item.getByRole('button', { name: 'Snooze', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Tomorrow/ }).click()

  await expect(page.getByText(/^Snoozed until /)).toBeVisible()
  await expect(item).toHaveCount(0)
  await expect.poll(async () => (await snoozed(page)).map((entry) => entry.id)).toEqual([id])

  // "Show snoozed items" swaps the list for the reminders panel, as in Electron
  // (`pages/inbox/inbox-list-view.tsx:961`): its Upcoming section has one row per snoozed capture.
  const upcomingEntry = page.getByRole('button', { name: /^Snooze me from the row/ })
  await page.locator('button[title="Show snoozed items (1)"]').click()
  await expect(page.getByRole('button', { name: /^Upcoming\s*1$/ })).toBeVisible()
  await expect(upcomingEntry).toBeVisible()
  await expect(item).toHaveCount(0)

  await page.locator('button[title="Hide snoozed items"]').click()
  await expect(upcomingEntry).toHaveCount(0)
  await expect(item).toHaveCount(0)
})

test('a capture whose snooze has passed is back in the list after a restart', async ({
  app,
  page
}) => {
  test.slow()
  await ready(page)
  const id = await capture(page, 'Snoozed for five seconds')
  const until = Date.now() + 5_000
  const response = await invoke<CaptureResponse>(page, 'inbox_snooze', {
    input: { itemId: id, snoozeUntil: new Date(until).toISOString() }
  })
  expect(response.success).toBe(true)
  expect((await snoozed(page)).map((entry) => entry.id)).toEqual([id])

  // The review scheduler's first tick runs when the vault opens (`shell/inbox_review.rs`), so a
  // restart past the snooze time resurfaces it without waiting for the next minute tick.
  await sleep(Math.max(0, until - Date.now()) + 1_000)
  await restart(app)
  await ready(page)

  await expect.poll(async () => (await snoozed(page)).length).toBe(0)
  await navigateTo(page, 'inbox')
  const item = row(page, id)
  await expect(item).toBeVisible()
  await expect(item.getByText(SNOOZE_PILL)).toHaveCount(0)
})

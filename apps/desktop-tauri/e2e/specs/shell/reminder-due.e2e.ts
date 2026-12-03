// A reminder that comes due while the app is closed fires when the vault next opens: the
// scheduler ticks once at open (crates/memry-desktop/src/tasks/reminders.rs:4-5), marks the
// reminder fired and files a `reminder` inbox item. This drives that item as a user does: the
// inbox lists it, the reminders panel shows it under Past, and its detail
// (components/inbox-detail/reminder-detail.tsx) snoozes it for an hour or archives it.
// Electron's T560 cases (apps/desktop/tests/e2e/integration.e2e.ts:346-385) click test ids no
// build renders and assert `expect(true)`; this spec replaces them with the real flow.
//
// Snooze and Archive act on the inbox item (`inbox_snooze`, `inbox_archive`), as in Electron's
// reminder detail; the reminder row stays fired. The spec reads the item back over `inbox_get`.
import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface ReminderRow {
  id: string
  remindAt: string
  status: string
  triggeredAt: string | null
}

interface InboxRow {
  id: string
  type: string
  snoozedUntil?: string | null
  archivedAt?: string | null
  metadata?: { reminderId?: string } | null
}

const SNOOZE_TITLE = 'Due reminder to snooze'
const ARCHIVE_TITLE = 'Due reminder to archive'
const HOUR_MS = 60 * 60 * 1000

const reminderStatus = async (page: Page, id: string): Promise<string | undefined> =>
  (await invoke<ReminderRow | null>(page, 'reminder_get', { id }))?.status

const inboxItem = (page: Page, id: string) => invoke<InboxRow | null>(page, 'inbox_get', { id })

/** The active inbox item a firing of `reminderId` filed. */
async function firedItem(page: Page, reminderId: string): Promise<InboxRow | undefined> {
  const list = await invoke<{ items: InboxRow[] }>(page, 'inbox_list', {
    input: { type: 'reminder' }
  })
  return list.items.find((item) => item.metadata?.reminderId === reminderId)
}

async function firedItemId(page: Page, reminderId: string): Promise<string> {
  await expect.poll(async () => (await firedItem(page, reminderId))?.id).toBeTruthy()
  const item = await firedItem(page, reminderId)
  return item!.id
}

const row = (page: Page, itemId: string) =>
  page.locator(`[role="listitem"][data-item-id="${itemId}"]`)

const panelSection = (page: Page, name: 'Upcoming' | 'Past') =>
  page.locator('section').filter({ hasText: new RegExp(`^${name}`) })

const openDetail = (page: Page) =>
  page.locator('[data-testid="inbox-detail-panel"][data-state="open"]')

async function showPanel(page: Page): Promise<void> {
  await page.locator('button[title^="Show snoozed items"]').click()
  await expect(panelSection(page, 'Upcoming')).toBeVisible()
}

async function hidePanel(page: Page): Promise<void> {
  await page.locator('button[title="Hide snoozed items"]').click()
  await expect(panelSection(page, 'Upcoming')).toHaveCount(0)
}

test.describe('a reminder that came due while the app was closed', () => {
  test('fires at the next open, then snoozes for an hour or archives from its inbox item', async ({
    app,
    page
  }) => {
    await appReady(page)
    const snoozeNote = await createNote(page, { title: SNOOZE_TITLE })
    const archiveNote = await createNote(page, { title: ARCHIVE_TITLE })

    // `reminder_create` refuses a time that is not in the future, so the reminders are set a
    // few seconds ahead and the spec waits that out before it restarts the app.
    const remindAt = new Date(Date.now() + 5_000).toISOString()
    const create = (targetId: string) =>
      invoke<ReminderRow>(page, 'reminder_create', {
        input: { targetType: 'note', targetId, remindAt }
      })
    const toSnooze = await create(snoozeNote.id)
    const toArchive = await create(archiveNote.id)
    expect(toSnooze.status).toBe('pending')
    expect(toArchive.status).toBe('pending')

    const untilDue = Date.parse(toSnooze.remindAt) - Date.now() + 500
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, untilDue)))

    await restart(app)
    await appReady(page)
    await waitForAppReady(page)

    for (const reminder of [toSnooze, toArchive]) {
      await expect.poll(() => reminderStatus(page, reminder.id)).toBe('triggered')
    }
    const snoozeItemId = await firedItemId(page, toSnooze.id)
    const archiveItemId = await firedItemId(page, toArchive.id)

    await navigateTo(page, 'inbox')
    await expect(row(page, snoozeItemId)).toBeVisible()
    await expect(row(page, archiveItemId)).toBeVisible()

    await showPanel(page)
    await expect(panelSection(page, 'Past')).toContainText(SNOOZE_TITLE)
    await expect(panelSection(page, 'Past')).toContainText(ARCHIVE_TITLE)
    await hidePanel(page)

    // Snooze "1 hour" from the fired item's detail.
    await row(page, snoozeItemId).click()
    const snoozeDetail = openDetail(page)
    await expect(snoozeDetail).toContainText('Reminder triggered')
    const clickedAt = Date.now()
    await snoozeDetail.getByRole('button', { name: '1 hour', exact: true }).click()

    await expect.poll(async () => (await inboxItem(page, snoozeItemId))?.snoozedUntil).toBeTruthy()
    const snoozedUntil = Date.parse((await inboxItem(page, snoozeItemId))!.snoozedUntil!)
    expect(snoozedUntil).toBeGreaterThanOrEqual(clickedAt + HOUR_MS - 60_000)
    expect(snoozedUntil).toBeLessThanOrEqual(Date.now() + HOUR_MS + 60_000)
    await expect(row(page, snoozeItemId)).toHaveCount(0)

    // The snoozed item still exists, so its detail stays open until closed.
    await snoozeDetail.getByRole('button', { name: 'Close panel' }).click()
    await expect(openDetail(page)).toHaveCount(0)

    await showPanel(page)
    await expect(panelSection(page, 'Upcoming')).toContainText(SNOOZE_TITLE)
    await expect(panelSection(page, 'Past')).not.toContainText(SNOOZE_TITLE)
    await hidePanel(page)

    // Archive the second one from the detail's "Reminder triggered" line.
    await row(page, archiveItemId).click()
    const archiveDetail = openDetail(page)
    const triggeredLine = archiveDetail.locator('p').filter({ hasText: 'Reminder triggered' })
    await expect(triggeredLine).toBeVisible()
    await triggeredLine.getByRole('button', { name: 'Archive', exact: true }).click()

    await expect.poll(async () => (await inboxItem(page, archiveItemId))?.archivedAt).toBeTruthy()
    await expect(row(page, archiveItemId)).toHaveCount(0)
    expect(await firedItem(page, toArchive.id)).toBeUndefined()
  })
})

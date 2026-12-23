// A `memry://` link from outside the app opens the item it names, with the app running and when
// the link starts the app (#4863). The links arrive through the e2e entry points of `e2e/HOOKS.md`
// ("Deep links"), never through the OS, which would start whichever app holds the scheme.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS, seedNote } from '../../harness/app-helpers'
import { INBOX_PANEL } from '../../harness/inbox'
import { invokeTest } from '../../harness/invoke-test'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { createTask, createTaskProject } from '../../harness/tasks'
import { test, expect } from '../../harness/test'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { invoke, vaultStatus } from '../../harness/vault-commands'
import { readMainLog, waitForMainLog } from '../../harness/wait'

const JOURNAL_DAY = '2021-03-04'
const EVENT_DAY = '2026-08-08'
const LABEL = 'Pay now'

interface Seeded {
  /** Each link kind, with the title its tab shows. */
  links: { kind: string; url: string; tab: string }[]
  inboxId: string
}

/** One item of every kind a link opens, made through the commands the app's own UI calls. */
async function seed(page: Page): Promise<Seeded> {
  const noteId = await seedNote(page, 'Deep Link Note')
  const taskId = await createTask(
    page,
    await createTaskProject(page, 'Deep Link'),
    'Deep Link Task'
  )
  const canvas = await invoke<{ id: string }>(page, 'canvas_create', {
    input: { title: 'Deep Link Canvas' }
  })
  const event = await invoke<{ event?: { id: string } | null }>(page, 'calendar_create_event', {
    input: {
      title: 'Deep Link Event',
      startAt: `${EVENT_DAY}T12:00:00.000Z`,
      endAt: `${EVENT_DAY}T13:00:00.000Z`,
      isAllDay: false
    }
  })
  const inbox = await invoke<{ success: boolean; item: { id: string } | null }>(
    page,
    'inbox_capture_text',
    { input: { title: 'Deep Link Capture', content: 'captured', source: 'inline' } }
  )
  if (!canvas.id || !event.event?.id || !inbox.item?.id) throw new Error('seeding failed')
  const label = `label=${encodeURIComponent(LABEL)}`
  return {
    links: [
      { kind: 'note', url: `memry://note/${noteId}?${label}`, tab: 'Deep Link Note' },
      { kind: 'task', url: `memry://task/${taskId}`, tab: 'Tasks' },
      { kind: 'canvas', url: `memry://canvas/${canvas.id}?${label}`, tab: 'Deep Link Canvas' },
      { kind: 'journal', url: `memry://journal/${JOURNAL_DAY}`, tab: `Journal - ${JOURNAL_DAY}` },
      {
        kind: 'calendar',
        url: `memry://calendar/event/${event.event.id}?date=${EVENT_DAY}`,
        tab: 'Calendar'
      }
    ],
    inboxId: inbox.item.id
  }
}

const trigger = (app: TauriApp, url: string) => invokeTest(app, 'e2e_trigger_deep_link', { url })

const tabTitles = (page: Page) => page.locator(SELECTORS.tab).allTextContents()

/** The active tab if it is named `title`; the name leaves out its icon's text ("15Calendar"). */
const activeTab = (page: Page, title: string) =>
  page.locator(`${SELECTORS.activeTab}[aria-label="${title}"]`)

/** The `[error]` lines main logged after the first `from` characters of its log. */
const errorLinesSince = (app: TauriApp, from: number): string[] =>
  readMainLog(app.dirs.logDir)
    .slice(from)
    .split('\n')
    .filter((line) => line.includes('[error]'))

test.describe('deep links from outside the app', () => {
  test('each kind opens its item in a tab while the app runs', async ({
    app,
    page,
    testVaultPath
  }) => {
    await vaultOpen(page)
    const { links } = await seed(page)

    for (const link of links) {
      await trigger(app, link.url)
      await expect(activeTab(page, link.tab)).toHaveCount(1, { timeout: 15_000 })
    }

    // The sender's label is display text from anyone: the tabs show the items' own titles.
    expect((await tabTitles(page)).some((title) => title.includes(LABEL))).toBe(false)
    // Showing a day writes no journal file; only typing in it does.
    expect(existsSync(join(testVaultPath, 'journal', `${JOURNAL_DAY}.md`))).toBe(false)
  })

  test('each kind opens its item when the link starts the app', async ({ app, page }) => {
    test.setTimeout(600_000)
    await vaultOpen(page)
    const { links } = await seed(page)

    for (const link of links) {
      app.control.extraEnv.MEMRY_TEST_DEEP_LINK_URL = link.url
      await restart(app)
      await vaultOpen(page)
      await expect(activeTab(page, link.tab)).toHaveCount(1, { timeout: 30_000 })
    }
  })

  test('an unknown id shows the view not-found state and logs no error', async ({ app, page }) => {
    await vaultOpen(page)
    const from = readMainLog(app.dirs.logDir).length

    await trigger(app, 'memry://canvas/no-such-canvas')
    await expect(page.getByText('This canvas could not be found')).toBeVisible({ timeout: 15_000 })
    // The note view crosses out the tab of a note that does not exist and shows an empty pane.
    await trigger(app, 'memry://note/no-such-note')
    await expect(activeTab(page, 'Note').locator('.line-through')).toHaveCount(1, {
      timeout: 15_000
    })
    await expect(page.locator(SELECTORS.noteTitle)).toHaveCount(0)

    expect(errorLinesSince(app, from)).toEqual([])
  })

  test('open?item focuses the inbox item; open and oauth open no tab', async ({ app, page }) => {
    await vaultOpen(page)
    const { links, inboxId } = await seed(page)

    await trigger(app, `memry://open?item=${inboxId}`)
    await expect(activeTab(page, 'Inbox')).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator(INBOX_PANEL)).toContainText('captured')

    const before = (await tabTitles(page)).length
    await trigger(app, 'memry://open')
    await trigger(app, 'memry://oauth/callback?code=c&state=s')
    // Links are delivered in order, so once this note tab shows the two before it have landed.
    await trigger(app, links[0].url)
    await expect(activeTab(page, links[0].tab)).toHaveCount(1, { timeout: 15_000 })
    expect(await tabTitles(page)).toHaveLength(before + 1)
  })

  // `test.use` would set the picker for every test of the file, so this one relaunches into it.
  test('with no vault open a link brings the window forward and opens nothing', async ({
    app,
    page
  }) => {
    app.control.extraEnv.MEMRY_FORCE_VAULT_PICKER = '1'
    await restart(app)
    await trigger(app, 'memry://note/any-note')
    expect(await waitForMainLog(app, 'with no vault open; the window only came forward')).toBe(true)
    expect((await vaultStatus(page)).isOpen).toBe(false)
    await expect(page.locator(SELECTORS.tab)).toHaveCount(0)
  })
})

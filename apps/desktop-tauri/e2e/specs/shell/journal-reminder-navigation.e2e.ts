// Clicking a journal reminder must open the day the reminder stores, not today (#2071). The
// desktop-notification click is the path that was broken, so this delivers that exact event and
// then proves the destination by TYPING into the journal the app landed on: the text has to end
// up in the target day's file in the vault, and today's file must not have it.
//
// The vault file is the assertion on purpose: it is the app's own answer about which entry was
// open, rather than a rendered date string that could be right for the wrong reason.
//
// Ported from Electron's `journal-reminder-navigation.e2e.ts`: `window.api.reminders.*` is
// `reminder_create` / `reminder_list`, and the main process's `reminder:clicked` send is the
// `reminder-clicked-event` the Rust notification click emits, delivered over `e2e_emit`.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { browser } from '@wdio/globals'

import { navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { invokeTest } from '../../harness/invoke-test'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface ReminderRow {
  id: string
  targetType: string
  targetId: string
}

interface ElementKeys {
  findElement(using: 'css selector', value: string): Promise<Record<string, string>>
  elementSendKeys(elementId: string, text: string): Promise<void>
}

/** The day's editor once its day has loaded: the one shown while it loads takes no input. */
const DAY_EDITOR = '.bn-editor[contenteditable="true"]'

test.describe('journal reminder navigation', () => {
  test('a due journal reminder opens its own date, not today', async ({
    app,
    page,
    testVaultPath
  }) => {
    await appReady(page)
    await waitForAppReady(page)
    await navigateTo(page, 'journal')

    // Both dates are computed in the renderer so they are the same local days the app resolves:
    // a UTC-derived key is a different day for half the world.
    const { targetDate, targetMonth, today } = await page.evaluate(() => {
      const key = (date: Date): string =>
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
          date.getDate()
        ).padStart(2, '0')}`
      const past = new Date()
      past.setDate(past.getDate() - 40)
      return {
        targetDate: key(past),
        targetMonth: past.toLocaleString('en-US', { month: 'long' }),
        today: key(new Date())
      }
    })

    await invoke(page, 'reminder_create', {
      input: {
        targetType: 'journal',
        targetId: targetDate,
        remindAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        title: 'Revisit this day'
      }
    })
    const listed = await invoke<{ reminders: ReminderRow[] }>(page, 'reminder_list', {
      input: { targetType: 'journal', targetId: targetDate }
    })
    const reminder = listed.reminders[0]

    expect(reminder.targetId).toBe(targetDate)

    // The OS notification click, as the Rust side delivers it: a hint the renderer reads back.
    await invokeTest(app, 'e2e_emit', {
      event: 'reminder-clicked-event',
      payload: {
        reminder: { id: reminder.id, targetType: reminder.targetType, targetId: reminder.targetId }
      }
    })

    // Today's entry is already open, and the renderer reads the clicked reminder back before it
    // navigates, so typing waits for the journal to show the target day's month (40 days back is
    // always another month) instead of landing in today's editor first.
    await expect(
      page
        .locator('nav[aria-label="Journal date navigation"]')
        .getByRole('button', { name: targetMonth, exact: true })
    ).toBeVisible({ timeout: 15_000 })

    // Electron clicks the editor and types. WebKit's driver sends key actions to no editable
    // element, so the keys go to the loaded day's editor itself (WebDriver Element Send Keys),
    // as `specs/notes/journal.e2e.ts` types into a day.
    const editor = page.locator(DAY_EDITOR).first()
    await editor.waitFor({ state: 'visible', timeout: 15_000 })
    const driver = browser as unknown as ElementKeys
    const element = await driver.findElement('css selector', DAY_EDITOR)
    await driver.elementSendKeys(Object.values(element)[0], 'Reminder navigation landed here.')

    const read = (date: string): string => {
      const file = join(testVaultPath, 'journal', `${date}.md`)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    }

    await expect
      .poll(() => read(targetDate), { timeout: 20_000 })
      .toContain('Reminder navigation landed here.')
    expect(read(today)).not.toContain('Reminder navigation landed here.')
  })
})

// Tab session restore and a second app window, the native tab context menu and the notes tree
// menus, the settings panels, shortcuts in different contexts, tab activation history and the
// empty states. Ported from Electron's `session-context-settings-states.e2e.ts` (#3517) with its
// assertions, on the empty vault Electron's fixture opened. Tauri facts that shape the port:
// - `window.api.notes` is not on the Tauri `window.api`: notes and folders go through the
//   `notes_*` commands the renderer's notes service calls.
// - The tab context menu is native, which WebDriver cannot click: the case queues its answer with
//   `e2e_set_next_context_menu_selection` and reads the items with `e2e_last_context_menu_items`,
//   Electron's `__memryNextContextMenuSelection` and `__memryLastContextMenuItems`.
// - `e2e_create_secondary_window` answers the new window's label, which is its WebDriver handle.
import {
  SELECTORS,
  createNote,
  dismissFirstRunOnboarding,
  navigateTo,
  openSettingsView,
  showAllTasksScope,
  waitForAppReady
} from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { test, expect } from '../../harness/empty-vault'
import { invokeTest } from '../../harness/invoke-test'
import { listedNotes } from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart, type TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

interface WindowSwitcher {
  switchToWindow(handle: string): Promise<void>
}

/** Electron's `ready`: the app shell is up, the vault is open and onboarding is dismissed. */
async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
  await dismissFirstRunOnboarding(page)
}

function uniqueLabel(label: string): string {
  return `E2E ${label} ${Date.now()}`
}

async function tabTitles(page: Page): Promise<string[]> {
  return (await page.locator(SELECTORS.tab).allTextContents()).map((text) => text.trim())
}

async function activeTabTitle(page: Page): Promise<string> {
  return ((await page.locator(SELECTORS.activeTab).first().textContent()) ?? '').trim()
}

/** Every title has a tab whose text contains it: Electron's `arrayContaining(stringContaining)`. */
async function tabsContainAll(page: Page, titles: string[]): Promise<boolean> {
  const tabs = await tabTitles(page)
  return titles.every((title) => tabs.some((tab) => tab.includes(title)))
}

async function createSecondaryWindow(app: TauriApp, page: Page): Promise<string> {
  const label = await invokeTest<string>(app, 'e2e_create_secondary_window')
  await (app.executor as unknown as WindowSwitcher).switchToWindow(label)
  await ready(page)
  return label
}

async function openNoteTabs(page: Page, titles: string[]): Promise<void> {
  const notes: Array<{ id: string; title: string }> = []
  for (const title of titles) {
    const note = await invoke<{ id: string; title: string }>(page, 'notes_create', {
      input: { title, content: `Body for ${title}` }
    })
    notes.push({ id: note.id, title: note.title })
  }

  for (const note of notes) {
    // The event has no queue: one sent before the shell's listener mounts is lost, so send it
    // until the tab shows. Opening a note that has a tab focuses that tab.
    const tab = page.locator(SELECTORS.tab).filter({ hasText: note.title }).first()
    await expect
      .poll(async () => {
        await page.evaluate((detail) => {
          window.dispatchEvent(new CustomEvent('memry:test-open-note', { detail }))
        }, note)
        return tab.isVisible().catch(() => false)
      })
      .toBe(true)
  }
}

/**
 * Waits until the stored tab session names every title. The renderer saves it on a 1 s debounce
 * and again on `beforeunload`. On macOS the `beforeunload` save did not land before the driver's
 * refresh (run 46774768138: no tab came back), so a reload first waits for the debounced save, as
 * the "after auto-save" quit of `tab-session-restore.e2e.ts` does.
 */
async function waitForSavedTabs(page: Page, titles: string[]): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((wanted: string[]) => {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i)
          if (!key?.startsWith('memry_tab_state:')) continue
          const stored = localStorage.getItem(key) ?? ''
          if (wanted.every((title) => stored.includes(title))) return true
        }
        return false
      }, titles)
    )
    .toBe(true)
}

async function openTreeContextMenu(target: Locator): Promise<void> {
  await target.evaluate((element: Element) => {
    element.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2 })
    )
  })
}

async function getFolderPaths(page: Page): Promise<string[]> {
  const folders = await invoke<Array<{ path: string }>>(page, 'notes_get_folders')
  return folders.map((folder) => folder.path)
}

const createFolder = (page: Page, path: string) => invoke(page, 'notes_create_folder', { path })

test.describe('Session, context menu, settings, shortcuts, and state E2E', () => {
  test('restores tab session after reload and relaunch and supports a second app window', async ({
    app,
    page
  }) => {
    await ready(page)
    const titles = [uniqueLabel('Session One'), uniqueLabel('Session Two')]
    await openNoteTabs(page, titles)

    await expect.poll(() => tabsContainAll(page, titles)).toBe(true)

    await waitForSavedTabs(page, titles)
    await page.reload()
    await ready(page)

    await expect.poll(() => tabsContainAll(page, titles)).toBe(true)

    // #3547: a graceful quit and a relaunch on the same app-data dir bring the tabs back too.
    // Electron's spec stops at the reload.
    await restart(app)
    await ready(page)

    await expect.poll(() => tabsContainAll(page, titles)).toBe(true)

    await createSecondaryWindow(app, page)
    await expect(page.locator(SELECTORS.tabBar).first()).toBeVisible()
    await dismissFirstRunOnboarding(page)
    await page.getByRole('button', { name: 'Inbox', exact: true }).click()
    await expect(page.locator(SELECTORS.activeTab).first()).toContainText('Inbox')
    await (app.executor as unknown as WindowSwitcher).switchToWindow('main')
  })

  test('handles native tab context menu action and notes tree note/folder actions', async ({
    app,
    page
  }) => {
    await ready(page)
    const titles = [uniqueLabel('Tab Context One'), uniqueLabel('Tab Context Two')]
    const folderPath = uniqueLabel('Folder Context')
    await openNoteTabs(page, titles)
    await createFolder(page, folderPath)
    await waitForSavedTabs(page, titles)
    await page.reload()
    await ready(page)

    await invokeTest(app, 'e2e_set_next_context_menu_selection', { selection: 'close-others' })

    const countBefore = await page.locator(SELECTORS.tab).count()
    expect(countBefore).toBeGreaterThan(1)
    await page.locator(SELECTORS.tab).first().click({ button: 'right' })

    await expect.poll(() => page.locator(SELECTORS.tab).count()).toBe(1)
    await expect
      .poll(async () =>
        (await invokeTest<Array<{ id: string }>>(app, 'e2e_last_context_menu_items')).map(
          (item) => item.id
        )
      )
      .toContain('close-others')

    const treeNode = page.locator('[data-tree-node-id]').filter({ hasText: titles[0] }).first()
    await expect(treeNode).toBeVisible()
    await openTreeContextMenu(treeNode)
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible()
    await page.getByRole('menuitem', { name: /^Delete$/ }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.getByRole('button', { name: /^Delete$/ }).click()
    await expect
      .poll(async () => (await listedNotes(page)).some((note) => note.title === titles[0]))
      .toBe(false)

    const folderNode = page.locator(`[data-tree-node-id="folder-${folderPath}"]`).first()
    await expect(folderNode).toBeVisible()
    await openTreeContextMenu(folderNode)
    await expect(page.getByRole('menuitem', { name: /^New Folder$/ })).toBeVisible()
    await page.getByRole('menuitem', { name: /^New Folder$/ }).click()
    await expect.poll(() => getFolderPaths(page)).toContain(`${folderPath}/Untitled Folder`)

    await openTreeContextMenu(folderNode)
    await page.getByRole('menuitem', { name: /^Delete$/ }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.getByRole('button', { name: /^Delete$/ }).click()
    await expect.poll(() => getFolderPaths(page)).not.toContain(folderPath)
  })

  test('renders Account, Calendar OAuth, AI, Templates, and Shortcuts settings panels', async ({
    page
  }) => {
    await ready(page)
    await openSettingsView(page, 'account')
    await expect(page.getByText('Set up Sync')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()

    await openSettingsView(page, 'calendar')
    await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible()
    await expect(page.getByText('Default behavior')).toBeVisible()

    await openSettingsView(page, 'ai')
    await expect(page.getByRole('heading', { name: 'AI Assistant' })).toBeVisible()
    await expect(page.getByText('Inline editing')).toBeVisible()

    await openSettingsView(page, 'templates')
    await expect(page.getByRole('heading', { name: 'Templates', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New Template' })).toBeVisible()

    await openSettingsView(page, 'shortcuts')
    await expect(page.getByRole('heading', { name: 'Keyboard Shortcuts' })).toBeVisible()
    await expect(page.getByPlaceholder('Search shortcuts...')).toBeVisible()
  })

  test('opens keyboard help and command palette shortcuts in different contexts', async ({
    page
  }) => {
    await ready(page)
    await page.keyboard.press('?')
    await expect(page.getByRole('dialog').filter({ hasText: 'Keyboard Shortcuts' })).toBeVisible()
    await page.keyboard.press('Escape')

    await page.keyboard.press(`${MOD}+k`)
    const searchInput = page.locator('[cmdk-input], input[placeholder*="Search"]').first()
    await expect(searchInput).toBeVisible()
    await page.keyboard.press('Escape')

    await createNote(page, uniqueLabel('Shortcut Context'), 'typing target')
    await page.locator(SELECTORS.noteEditor).first().click()
    await page.keyboard.press(`${MOD}+k`)
    await expect(searchInput).toBeVisible()
  })

  test('round-trips tab activation history with keyboard and mouse navigation', async ({
    page
  }) => {
    await ready(page)
    const titles = [
      uniqueLabel('History One'),
      uniqueLabel('History Two'),
      uniqueLabel('History Three')
    ]
    await openNoteTabs(page, titles)

    for (const title of titles) {
      await page.locator(SELECTORS.tab).filter({ hasText: title }).first().click()
      await expect.poll(() => activeTabTitle(page)).toContain(title)
    }

    await page.keyboard.press(`${MOD}+[`)
    await expect.poll(() => activeTabTitle(page)).toContain(titles[1])
    await page.keyboard.press(`${MOD}+[`)
    await expect.poll(() => activeTabTitle(page)).toContain(titles[0])
    await page.keyboard.press(`${MOD}+]`)
    await expect.poll(() => activeTabTitle(page)).toContain(titles[1])

    await page.evaluate(() => {
      window.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true }))
    })
    await expect.poll(() => activeTabTitle(page)).toContain(titles[0])

    await page.evaluate(() => {
      window.dispatchEvent(new MouseEvent('mousedown', { button: 4, bubbles: true }))
    })
    await expect.poll(() => activeTabTitle(page)).toContain(titles[1])
  })

  test('shows empty states for notes, inbox, tasks, calendar, and folder view', async ({
    page
  }) => {
    await ready(page)
    await navigateTo(page, 'notes')
    await expect(page.getByText('No notes yet')).toBeVisible()

    await navigateTo(page, 'inbox')
    await expect(page.getByText('Inbox Zero')).toBeVisible()

    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await expect(page.getByText('No tasks yet')).toBeVisible()

    await navigateTo(page, 'calendar')
    await expect(page.locator('[data-testid="calendar-page"]')).toBeVisible()
    await expect(page.locator('[data-testid="calendar-view"] [data-visual-type]')).toHaveCount(0)

    await createFolder(page, 'E2E Empty Folder')
    await page.reload()
    await ready(page)
    const folderNode = page.locator('[data-tree-node-id="folder-E2E Empty Folder"]').first()
    await expect(folderNode).toBeVisible()
    // As for notes: send the event until its folder tab shows the empty state.
    const emptyFolder = page.getByText('No notes in this folder')
    await expect
      .poll(async () => {
        await page.evaluate((folderPath) => {
          window.dispatchEvent(
            new CustomEvent('memry:test-open-folder', {
              detail: { path: folderPath, title: folderPath }
            })
          )
        }, 'E2E Empty Folder')
        return emptyFolder.isVisible().catch(() => false)
      })
      .toBe(true)
    await expect(emptyFolder).toBeVisible()
  })
})

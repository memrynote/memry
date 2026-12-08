// Keyboard shortcuts and the native menu bridge (inv09 #11 #12). WebDriver can press neither a
// native menu item nor its key equivalent, so a spec runs an item with `e2e_menu_activate` and a
// chord as a key event in the page. The `Keyboard shortcuts` block ports the rest of Electron's
// `keyboard-shortcuts.e2e.ts` (#3547): the navigation and view chords, ⌘N and the
// open-pages-in-new-tab preference, the tab and pane chords (also with the caret in a note), the
// editor formatting chords, a rebind through Settings, and the adjacent-vault chords.
import { dirname } from 'node:path'

import {
  dismissFirstRunOnboarding,
  setOpenPagesInNewTab,
  waitForAppReady
} from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { typeInEditor } from '../../harness/editor'
import { invokeTest } from '../../harness/invoke-test'
import { NOTE_EDITOR, NOTE_TITLE } from '../../harness/notes'
import { pressActions } from '../../harness/pw-compat/keys'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke, type SelectResponse, vaultStatus } from '../../harness/vault-commands'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const MOD_KEY = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }

interface MenuNode {
  id: string | null
  label: string
  accelerator: string | null
  children: MenuNode[]
}

const palette = (page: Page) => page.locator('[cmdk-input]')
const settingsView = (page: Page) => page.getByTestId('settings-view')
const helpDialog = (page: Page) => page.getByRole('dialog', { name: 'Keyboard Shortcuts' })
const sidebar = (page: Page) => page.locator('[data-slot="sidebar"][data-side="left"]')

/** The app zoom the renderer saved, which it also hands to `app_set_zoom_factor`. */
async function zoomFactor(page: Page): Promise<number> {
  const general = await invoke<{ zoomFactor?: number }>(page, 'settings_get_group', {
    group: 'general'
  })
  return general.zoomFactor ?? 1
}

function findItem(nodes: MenuNode[], id: string): MenuNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node
    const inner = findItem(node.children, id)
    if (inner) return inner
  }
  return undefined
}

/**
 * Whether the app's command dispatcher takes a keydown. It cancels exactly the keys it runs, so a
 * key it passes on stays uncancelled.
 */
function dispatcherTakes(page: Page, keys: KeyboardEventInit): Promise<boolean> {
  return page.evaluate((init) => {
    const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    return event.defaultPrevented
  }, keys)
}

interface ChordModifiers {
  ctrl?: boolean
  shift?: boolean
  alt?: boolean
  meta?: boolean
}

/**
 * A chord on a non-character key, as a synthetic keydown and keyup on the focused element.
 * tauri-plugin-wdio-webdriver 1.5.0 sends held modifiers only with character keys
 * (`harness/marquee.ts`), so `press('Control+Tab')` reaches the page as a bare Tab.
 */
function pressKeyChord(
  page: Page,
  key: 'Tab' | 'ArrowLeft' | 'ArrowRight',
  modifiers: ChordModifiers
): Promise<void> {
  return page.evaluate(
    ({ name, ctrl, shift, alt, meta }: { name: string } & Required<ChordModifiers>) => {
      const init = {
        key: name,
        code: name,
        ctrlKey: ctrl,
        shiftKey: shift,
        altKey: alt,
        metaKey: meta,
        bubbles: true,
        cancelable: true
      }
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', init))
      target.dispatchEvent(new KeyboardEvent('keyup', init))
    },
    {
      name: key,
      ctrl: modifiers.ctrl === true,
      shift: modifiers.shift === true,
      alt: modifiers.alt === true,
      meta: modifiers.meta === true
    }
  )
}

const prevTabChord = (page: Page) => pressKeyChord(page, 'Tab', { ctrl: true, shift: true })
const nextTabChord = (page: Page) => pressKeyChord(page, 'Tab', { ctrl: true })

/** Moves the focus off any field: app chords stand down while one has it. */
async function blur(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
}

/**
 * Opens search with ⌘K outside a field. Alone, ⌘K arms a 1 s pane chord (#6389) that a window blur
 * abandons by design, and on Windows CI another worker's app takes the foreground at any time. A
 * key that is no pane chord, in the same action list, settles the chord as soon as it lands
 * (ArrowDown types no character, so the query stays empty). The driver spaces keys up to 0.2 s
 * apart on a loaded runner, so a blur can still fall between them: then nothing opens, and this
 * presses again, as a user would.
 */
async function openSearch(page: Page): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    await page.core.keys([...pressActions(`${MOD}+k`), ...pressActions('ArrowDown')])
    try {
      await expect(palette(page)).toBeVisible({ timeout: 5000 })
      return
    } catch (error) {
      if (attempt === 3) throw error
    }
  }
}

/** Runs `open`, waits for `shown`, then closes it with Escape. */
async function opensAndCloses(
  page: Page,
  open: () => Promise<unknown>,
  shown: ReturnType<Page['locator']>
): Promise<void> {
  await open()
  await expect(shown).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(shown).toHaveCount(0)
  await blur(page)
}

test('a menu item runs its command in the page', async ({ app, page }) => {
  await appReady(page)
  await blur(page)
  const activate = (id: string) => () => invokeTest(app, 'e2e_menu_activate', { id })

  await opensAndCloses(page, activate('nav.search'), palette(page))
  await opensAndCloses(page, activate('nav.commands'), palette(page))
  await opensAndCloses(page, activate('nav.settings'), settingsView(page))
  await opensAndCloses(page, activate('view.shortcuts'), helpDialog(page))

  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  await activate('view.toggleSidebar')()
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  await activate('view.toggleSidebar')()
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')

  await activate('view.zoomIn')()
  await expect.poll(() => zoomFactor(page)).toBeGreaterThan(1)
  await activate('view.actualSize')()
  await expect.poll(() => zoomFactor(page)).toBe(1)
})

test('a chord pressed in the page runs the same command', async ({ page }) => {
  await appReady(page)
  await blur(page)
  const press = (chord: string) => () => page.keyboard.press(chord)

  await opensAndCloses(page, () => openSearch(page), palette(page))
  await opensAndCloses(page, press(`${MOD}+p`), palette(page))
  await opensAndCloses(page, press(`${MOD}+,`), settingsView(page))
  await opensAndCloses(page, press(`${MOD}+/`), helpDialog(page))

  await page.keyboard.press(`${MOD}+b`)
  await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed')
  await page.keyboard.press(`${MOD}+b`)
  await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')

  await page.keyboard.press(`${MOD}+=`)
  await expect.poll(() => zoomFactor(page)).toBeGreaterThan(1)
  await page.keyboard.press(`${MOD}+0`)
  await expect.poll(() => zoomFactor(page)).toBe(1)
})

test('a rebind moves the menu shortcut and the page chord', async ({ app, page }) => {
  await appReady(page)
  const zoomIn = async () =>
    findItem(await invokeTest<MenuNode[]>(app, 'e2e_menu_tree'), 'view.zoomIn')
  const before = await zoomIn()
  if (process.platform === 'darwin') expect(before?.accelerator).toBe('CmdOrCtrl+=')
  else expect(before?.label).toBe('Zoom In\tCtrl+=')

  await invoke(page, 'settings_set_group', {
    group: 'keyboard',
    patch: { overrides: { 'view.zoomIn': { key: 'e', modifiers: { meta: true, alt: true } } } }
  })
  // macOS holds a live key equivalent; Windows and Linux show the shortcut in the label only, so
  // the editor keeps its keys.
  if (process.platform === 'darwin') {
    await expect.poll(async () => (await zoomIn())?.accelerator).toBe('CmdOrCtrl+Alt+E')
  } else {
    await expect.poll(async () => (await zoomIn())?.label).toBe('Zoom In\tCtrl+Alt+E')
    expect((await zoomIn())?.accelerator).toBeNull()
  }

  await blur(page)
  // The page takes the new chord once the override reaches it, and runs Zoom In. The same override
  // unbinds the old chord, so the page passes it on.
  await expect.poll(() => dispatcherTakes(page, { ...MOD_KEY, altKey: true, key: 'e' })).toBe(true)
  await expect.poll(() => zoomFactor(page)).toBeGreaterThan(1)
  expect(await dispatcherTakes(page, { ...MOD_KEY, key: '=' })).toBe(false)
})

/**
 * Presses a chord that reloads the page. The reload starts on the key-down, and the driver then
 * sends the key-up (and the modifier-ups) to `document.activeElement`, which is null once the old
 * document is going away: Safari's driver answers `null is not an object (evaluating
 * 'activeEl.dispatchEvent')`. That failure is the reload the chord asked for, so the caller
 * checks for the reload itself, and any other driver error still throws.
 */
async function pressReloadChord(page: Page, chord: string): Promise<void> {
  try {
    await page.keyboard.press(chord)
  } catch (error) {
    if (!String(error).includes('activeEl.dispatchEvent')) throw error
  }
}

// `build:e2e` is a debug build, so it has the developer keys (`windows/scripts/dev-keys.js`). The
// evidence pass on a release build shows they do nothing there.
test('a debug build reloads the page on Cmd/Ctrl+R and on F5', async ({ page }) => {
  await appReady(page)
  for (const chord of [`${MOD}+r`, 'F5']) {
    await page.evaluate(() => {
      ;(window as unknown as { __beforeReload?: boolean }).__beforeReload = true
    })
    await pressReloadChord(page, chord)
    // The page is gone while it reloads, so a failed read counts as the old page.
    await expect
      .poll(() =>
        page
          .evaluate(
            () => (window as unknown as { __beforeReload?: boolean }).__beforeReload === true
          )
          .catch(() => true)
      )
      .toBe(false)
    await appReady(page)
  }
})

// Kept vault workspaces stay mounted but hidden; count only the visible one.
const tabs = (page: Page) => page.locator('[role="tab"][data-group-id]:visible')
const panes = (page: Page) => page.locator('[role="tablist"][data-group-id]:visible')
const activeTab = (page: Page) =>
  page.locator('[role="tab"][data-group-id][aria-selected="true"]:visible')
const pinnedTabs = (page: Page) => page.locator('[role="tab"][data-pinned="true"]:visible')
const picker = (page: Page) => page.locator('[data-slot="picker-content"]')
const editor = (page: Page) => page.locator(`${NOTE_EDITOR}:visible`).first()
const titleField = (page: Page) => page.locator(`${NOTE_TITLE}:visible`).first()

const activeTabId = (page: Page) => activeTab(page).first().getAttribute('data-tab-id')

/**
 * Whether the focus is in a note's title field. WebKit matches `:focus` only while the window
 * itself has the focus, which a WebDriver-driven window need not have, so this reads
 * `document.activeElement`.
 */
const titleFocused = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Note title')

/** A ready app with the open-pages-in-new-tab preference on, as Electron's `beforeEach`. */
async function ready(page: Page): Promise<void> {
  await appReady(page)
  await waitForAppReady(page)
  await setOpenPagesInNewTab(page, true)
  await blur(page)
}

/**
 * A note tab, opened through ⌘N. ⌘N follows the open-pages-in-new-tab preference like every
 * other creation surface (#1660), so `ready` turns it on and this adds a tab. The note starts
 * with its title field focused (#3323).
 */
async function newNoteTab(page: Page): Promise<void> {
  const before = await tabs(page).count()
  await blur(page)
  await page.keyboard.press(`${MOD}+n`)
  await expect(tabs(page)).toHaveCount(before + 1)
  await expect.poll(() => titleFocused(page)).toBe(true)
  await blur(page)
}

/** Waits until the open vault is the one `wanted` accepts and its shell is mounted. */
async function vaultSettled(page: Page, wanted: (path: string | null) => boolean): Promise<void> {
  await expect
    .poll(
      async () => {
        const status = await vaultStatus(page)
        return status.isOpen && wanted(status.path)
      },
      { timeout: 20_000 }
    )
    .toBe(true)
  await page.locator('[data-sidebar="trigger"]:visible').first().waitFor({ state: 'visible' })
  await dismissFirstRunOnboarding(page)
  await blur(page)
}

test.describe('Keyboard shortcuts', () => {
  // ⌘K, ⌘P, ⌘,, ⌘/, ⌘B, ⌘= and ⌘0 are in the chord test above; this checks the rest of
  // Electron's case.
  test('navigation and view chords open what they name', async ({ page }) => {
    await ready(page)

    // Search: ⌘K. The commands palette: ⌘P.
    for (const [open, placeholder] of [
      [() => openSearch(page), /search/i],
      [() => page.keyboard.press(`${MOD}+p`), /command/i]
    ] as const) {
      await open()
      await expect(palette(page)).toBeVisible()
      await expect(palette(page)).toHaveAttribute('placeholder', placeholder)
      await page.keyboard.press('Escape')
      await expect(palette(page)).toHaveCount(0)
      await blur(page)
    }

    // Shortcuts help: ?
    await opensAndCloses(page, () => page.keyboard.press('Shift+?'), helpDialog(page))

    // Switch vault: ⌘⇧O
    await opensAndCloses(page, () => page.keyboard.press(`${MOD}+Shift+O`), picker(page).first())

    // New note: ⌘N. It focuses the new note's title field, and app chords must still get through
    // that field: ⌘N again, then ⌘W.
    await newNoteTab(page)
    const count = await tabs(page).count()
    await page.keyboard.press(`${MOD}+n`)
    await expect(tabs(page)).toHaveCount(count + 1)
    await expect.poll(() => titleFocused(page)).toBe(true)
    await page.keyboard.press(`${MOD}+n`)
    await expect(tabs(page)).toHaveCount(count + 2)
    await expect.poll(() => titleFocused(page)).toBe(true)
    await page.keyboard.press(`${MOD}+w`)
    await expect(tabs(page)).toHaveCount(count + 1)
    await blur(page)

    // Zoom: ⌘= / ⌘⇧+ / ⌘- / ⌘0
    const base = await zoomFactor(page)
    await page.keyboard.press(`${MOD}+=`)
    await expect.poll(() => zoomFactor(page)).toBeGreaterThan(base)
    const zoomed = await zoomFactor(page)
    await page.keyboard.press(`${MOD}+Shift++`)
    await expect.poll(() => zoomFactor(page)).toBeGreaterThan(zoomed)
    await page.keyboard.press(`${MOD}+-`)
    await expect.poll(() => zoomFactor(page)).toBe(zoomed)
    await page.keyboard.press(`${MOD}+0`)
    await expect.poll(() => zoomFactor(page)).toBe(base)
  })

  test('⌘N follows the open-pages-in-new-tab preference', async ({ page }) => {
    await ready(page)
    await newNoteTab(page)
    const count = await tabs(page).count()

    // Off: the note takes over the active tab instead of adding one.
    await setOpenPagesInNewTab(page, false)
    await page.keyboard.press(`${MOD}+n`)
    await expect.poll(() => titleFocused(page)).toBe(true)
    await expect(tabs(page)).toHaveCount(count)
    await blur(page)

    // On: every ⌘N adds a tab.
    await setOpenPagesInNewTab(page, true)
    await page.keyboard.press(`${MOD}+n`)
    await expect(tabs(page)).toHaveCount(count + 1)
    await expect.poll(() => titleFocused(page)).toBe(true)
  })

  test('tab and pane chords act on the tab strip', async ({ page }) => {
    await ready(page)

    // New tab menu: ⌘T
    await page.keyboard.press(`${MOD}+t`)
    await expect(picker(page).first()).toBeVisible()
    await expect(picker(page).first()).toContainText('Inbox Capture')
    await page.keyboard.press('Escape')
    await expect(picker(page)).toHaveCount(0)
    await blur(page)

    await newNoteTab(page)
    await newNoteTab(page)
    const count = await tabs(page).count()
    const last = await activeTabId(page)

    // Previous / next tab: Ctrl+⇧Tab, Ctrl+Tab
    await prevTabChord(page)
    await expect.poll(() => activeTabId(page)).not.toBe(last)
    await nextTabChord(page)
    await expect.poll(() => activeTabId(page)).toBe(last)

    // Back / forward through tab history: ⌘[ ⌘]
    await page.keyboard.press(`${MOD}+[`)
    await expect.poll(() => activeTabId(page)).not.toBe(last)
    await page.keyboard.press(`${MOD}+]`)
    await expect.poll(() => activeTabId(page)).toBe(last)

    // Pin / unpin: ⌘⇧P
    await expect(pinnedTabs(page)).toHaveCount(0)
    await page.keyboard.press(`${MOD}+Shift+P`)
    await expect(pinnedTabs(page)).toHaveCount(1)
    await page.keyboard.press(`${MOD}+Shift+P`)
    await expect(pinnedTabs(page)).toHaveCount(0)

    // Duplicate: ⌘⇧D opens a second tab on the same note
    const title = await activeTab(page).first().textContent()
    await page.keyboard.press(`${MOD}+Shift+D`)
    await expect(tabs(page)).toHaveCount(count + 1)
    await expect.poll(() => activeTabId(page)).not.toBe(last)
    await expect(activeTab(page).first()).toHaveText(title ?? '')

    // Close / reopen: ⌘W ⌘⇧T. The duplicate goes first; reopening it would only focus the
    // original, which still shows the same note.
    await page.keyboard.press(`${MOD}+w`)
    await expect(tabs(page)).toHaveCount(count)
    await page.keyboard.press(`${MOD}+w`)
    await expect(tabs(page)).toHaveCount(count - 1)
    await page.keyboard.press(`${MOD}+Shift+T`)
    await expect(tabs(page)).toHaveCount(count)

    // Split right / close split / split down: ⌘\ ⌘⌥W ⌘⇧\
    await expect(panes(page)).toHaveCount(1)
    await page.keyboard.press(`${MOD}+\\`)
    await expect(panes(page)).toHaveCount(2)
    await page.keyboard.press(`${MOD}+Alt+w`)
    await expect(panes(page)).toHaveCount(1)
    await page.keyboard.press(`${MOD}+Shift+\\`)
    await expect(panes(page)).toHaveCount(2)
    await page.keyboard.press(`${MOD}+Alt+w`)
    await expect(panes(page)).toHaveCount(1)

    // Close all tabs in the pane: ⌘⇧W
    await page.keyboard.press(`${MOD}+Shift+W`)
    await expect.poll(() => tabs(page).count()).not.toBeGreaterThanOrEqual(count)
  })

  for (const surface of ['note editor', 'note title field'] as const) {
    test(`tab, pane and vault chords fire with the caret in the ${surface}`, async ({ page }) => {
      await ready(page)
      // The field of the active pane, focused directly. Two panes show two title fields, and the
      // pane a split remounts shows its field late, so `.first()` over the page named one pane at
      // the click and the other at the check. A click also lands on whatever a late layout shift
      // put there (the note's metadata, above the editor). The chords act on the active pane,
      // and what this test needs is the focus in its field.
      const focusField = async (): Promise<void> => {
        const pane = page.locator('[data-testid="tab-pane"][data-pane-active="true"]')
        const selector = surface === 'note editor' ? NOTE_EDITOR : NOTE_TITLE
        const field = pane.locator(`${selector}:visible`).first()
        await field.focus()
        await expect(field).toBeFocused()
      }

      await newNoteTab(page)
      await newNoteTab(page)
      const count = await tabs(page).count()

      // New tab menu: ⌘T
      await focusField()
      await page.keyboard.press(`${MOD}+t`)
      await expect(picker(page).first()).toContainText('Inbox Capture')
      await page.keyboard.press('Escape')
      await expect(picker(page)).toHaveCount(0)

      // Switch vault: ⌘⇧O
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+O`)
      await expect(picker(page).first()).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(picker(page)).toHaveCount(0)

      // Pin / unpin: ⌘⇧P
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+P`)
      await expect(pinnedTabs(page)).toHaveCount(1)
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+P`)
      await expect(pinnedTabs(page)).toHaveCount(0)

      // Previous / next tab: Ctrl+⇧Tab, Ctrl+Tab
      const current = await activeTabId(page)
      await focusField()
      await prevTabChord(page)
      await expect.poll(() => activeTabId(page)).not.toBe(current)
      const previous = await activeTabId(page)
      await focusField()
      await nextTabChord(page)
      await expect.poll(() => activeTabId(page)).toBe(current)

      // Back / forward, one step each: ⌘[ ⌘]
      await focusField()
      await page.keyboard.press(`${MOD}+[`)
      await expect.poll(() => activeTabId(page)).toBe(previous)
      await focusField()
      await page.keyboard.press(`${MOD}+]`)
      await expect.poll(() => activeTabId(page)).toBe(current)

      // Duplicate, then close the duplicate and the original, then reopen: ⌘⇧D ⌘W ⌘W ⌘⇧T
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+D`)
      await expect(tabs(page)).toHaveCount(count + 1)
      await focusField()
      await page.keyboard.press(`${MOD}+w`)
      await expect(tabs(page)).toHaveCount(count)
      await focusField()
      await page.keyboard.press(`${MOD}+w`)
      await expect(tabs(page)).toHaveCount(count - 1)
      // The close may land on Home, which has no field; go back to the other note.
      await tabs(page).filter({ hasText: 'New note' }).first().click()
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+T`)
      await expect(tabs(page)).toHaveCount(count)

      // Nothing leaked into either field as typed text.
      await expect.poll(() => titleField(page).inputValue()).toMatch(/^New note( \d+)?$/)
      await expect(editor(page)).toHaveText('')

      // Close all tabs in the pane: ⌘⇧W
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+W`)
      await expect.poll(() => tabs(page).count()).not.toBeGreaterThanOrEqual(count)

      // Split right / close split / split down: ⌘\ ⌘⌥W ⌘⇧\. A split clones the active tab and
      // keeps focus here, so ⌘⌥W closes this pane.
      await newNoteTab(page)
      await focusField()
      await page.keyboard.press(`${MOD}+\\`)
      await expect(panes(page)).toHaveCount(2)
      await focusField()
      await page.keyboard.press(`${MOD}+Alt+w`)
      await expect(panes(page)).toHaveCount(1)
      await focusField()
      await page.keyboard.press(`${MOD}+Shift+\\`)
      await expect(panes(page)).toHaveCount(2)
      await focusField()
      await page.keyboard.press(`${MOD}+Alt+w`)
      await expect(panes(page)).toHaveCount(1)
    })
  }

  test('editor formatting chords format the selection', async ({ page }) => {
    await ready(page)
    await newNoteTab(page)
    await editor(page).click()
    // Key actions put no text into a contenteditable and drop Shift from an arrow key, so the
    // text goes in through insertText and the selection is set on the DOM.
    await typeInEditor(page, 'abc')
    await editor(page).evaluate((root: Element) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node && !(node.textContent ?? '').includes('abc')) node = walker.nextNode()
      if (!node) throw new Error('typed text not in the editor')
      const start = (node.textContent ?? '').indexOf('abc')
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + 3)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    })
    // ProseMirror adopts the DOM selection on the next selectionchange; wait until its own
    // selection spans all three characters.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const dom = document.querySelector('.ProseMirror') as
            | (Element & { editor?: { state: { selection: { from: number; to: number } } } })
            | null
          const selection = dom?.editor?.state.selection
          return selection ? selection.to - selection.from : 0
        })
      )
      .toBe(3)

    // One mark at a time: inline code excludes every other mark.
    for (const [chord, tag] of [
      [`${MOD}+b`, 'strong'],
      [`${MOD}+i`, 'em'],
      [`${MOD}+u`, 'u'],
      [`${MOD}+Shift+S`, 's'],
      [`${MOD}+e`, 'code']
    ]) {
      const marked = editor(page).locator(tag).filter({ hasText: 'abc' })
      await page.keyboard.press(chord)
      await expect(marked).toHaveCount(1)
      await page.keyboard.press(chord)
      await expect(marked).toHaveCount(0)
    }
    // ⌘B is Bold inside the editor, never the sidebar toggle.
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded')
  })

  test('a rebind from Settings takes over and frees the default chord', async ({ app, page }) => {
    await ready(page)
    await page.keyboard.press(`${MOD}+,`)
    const settings = settingsView(page)
    await expect(settings).toBeVisible()
    await page
      .getByTestId('settings-nav')
      .getByRole('button', { name: 'Shortcuts', exact: true })
      .click()
    // Clicks a row's rebind button until the row records. The click is aimed at where the button
    // was when it settled, and on a loaded runner the list can shift before it lands, so the row
    // never records and its keys reach the app.
    const record = async (row: Locator): Promise<void> => {
      const recording = row.getByText('Press shortcut…')
      await expect
        .poll(async () => {
          if ((await recording.count()) === 0)
            await row.locator('[title="Click to rebind"]').click()
          return recording.count()
        })
        .toBe(1)
    }

    // While a row records, the app's own shortcuts stand down: ⌘K is reported as a conflict
    // instead of opening search, ⌘W instead of closing a tab.
    const tabsBefore = await tabs(page).count()
    const newNoteRow = settings.locator('.group').filter({ hasText: 'New Note' }).first()
    await record(newNoteRow)
    await page.keyboard.press(`${MOD}+k`)
    await expect(newNoteRow.getByText('Conflicts with: Search')).toBeVisible()
    await expect(palette(page)).toHaveCount(0)
    await page.keyboard.press(`${MOD}+w`)
    await expect(newNoteRow.getByText('Conflicts with: Close Tab')).toBeVisible()
    await page.waitForTimeout(300)
    await expect(tabs(page)).toHaveCount(tabsBefore)
    await page.keyboard.press('Escape')
    await expect(settings).toBeVisible()

    const row = settings.locator('.group').filter({ hasText: 'Split Right' }).first()
    await record(row)
    await page.keyboard.press(`${MOD}+Alt+KeyY`)
    await expect(row.getByText('Y', { exact: true })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await blur(page)

    await page.keyboard.press(`${MOD}+\\`)
    await page.waitForTimeout(300)
    await expect(panes(page)).toHaveCount(1)
    await page.keyboard.press(`${MOD}+Alt+KeyY`)
    await expect(panes(page)).toHaveCount(2)
    await page.keyboard.press(`${MOD}+Alt+w`)
    await expect(panes(page)).toHaveCount(1)

    // The help dialog shows the chord that is live, not the default.
    await page.keyboard.press(`${MOD}+/`)
    const splitRow = helpDialog(page).locator('div.grid').filter({ hasText: 'Split right' })
    await expect(splitRow.getByText('Y', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await blur(page)

    // Close tab is also a menu item. Rebinding it moves the menu shortcut too: the macOS key
    // equivalent, or the shortcut the Windows and Linux label shows.
    await invoke(page, 'settings_set_group', {
      group: 'keyboard',
      patch: { overrides: { 'tabs.closeTab': { key: 'e', modifiers: { meta: true, alt: true } } } }
    })
    const closeTab = async () =>
      findItem(await invokeTest<MenuNode[]>(app, 'e2e_menu_tree'), 'tabs.closeTab')
    if (process.platform === 'darwin') {
      await expect.poll(async () => (await closeTab())?.accelerator).toBe('CmdOrCtrl+Alt+E')
    } else {
      await expect.poll(async () => (await closeTab())?.label).toMatch(/\tCtrl\+Alt\+E$/)
    }

    await newNoteTab(page)
    const count = await tabs(page).count()
    await page.keyboard.press(`${MOD}+w`)
    await page.waitForTimeout(300)
    await expect(tabs(page)).toHaveCount(count)
    await page.keyboard.press(`${MOD}+Alt+KeyE`)
    await expect(tabs(page)).toHaveCount(count - 1)
  })

  test('adjacent-vault chords page between vaults, each with its own rebinds', async ({
    page,
    testVaultPath
  }) => {
    await ready(page)
    const firstPath = (await vaultStatus(page)).path
    await invoke(page, 'settings_set_group', {
      group: 'keyboard',
      patch: {
        overrides: { 'tabs.splitRight': { key: 'y', modifiers: { meta: true, alt: true } } }
      }
    })

    // Next to the fixture vault, so the fixture removes it after the app has closed (an open
    // vault holds its database files, which Windows will not delete).
    const created = await invoke<SelectResponse>(page, 'vault_create', {
      parentPath: dirname(testVaultPath),
      name: 'Shortcuts Second Vault'
    })
    expect(created.success).toBe(true)
    await vaultSettled(page, (path) => path !== firstPath)

    // The second vault has no rebinds: ⌘\ splits again.
    await page.keyboard.press(`${MOD}+\\`)
    await expect(panes(page)).toHaveCount(2)
    await page.keyboard.press(`${MOD}+Alt+w`)
    await expect(panes(page)).toHaveCount(1)

    const adjacent: ChordModifiers =
      process.platform === 'darwin' ? { ctrl: true, meta: true } : { ctrl: true, alt: true }
    const before = (await vaultStatus(page)).path
    await pressKeyChord(page, 'ArrowLeft', adjacent)
    await vaultSettled(page, (path) => path !== before)
    await pressKeyChord(page, 'ArrowRight', adjacent)
    await vaultSettled(page, (path) => path === before)

    // Back on the second vault, then page to the first: its rebind is live again.
    await pressKeyChord(page, 'ArrowLeft', adjacent)
    await vaultSettled(page, (path) => path === firstPath)
    await page.keyboard.press(`${MOD}+Alt+KeyY`)
    await expect(panes(page)).toHaveCount(2)
  })
})

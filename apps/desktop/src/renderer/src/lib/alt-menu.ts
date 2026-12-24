import { useEffect } from 'react'

import { commands, type MenuShortcut } from '../../../generated/bindings'
import { openLink } from './external-link-guard'
import { createLogger } from './logger'

const log = createLogger('AltMenu')

/** Windows and Linux have no menu bar showing: a bare Alt opens it (`menu_toggle_alt`). */
const MENU_PLATFORMS = new Set(['win32', 'linux'])

/**
 * Help > Documentation, a copy of `DOCS_URL` in `crates/memry-desktop-kernel/src/shell/menu_spec.rs`.
 * alt-menu.test.ts ("opens the menu_spec.rs DOCS_URL ... on F1 on Windows") fails when they differ.
 */
const DOCS_URL = 'https://docs.memrynote.com'

export interface AltMenuHost {
  addEventListener(type: string, listener: EventListener, capture?: boolean): void
  removeEventListener(type: string, listener: EventListener, capture?: boolean): void
}

interface KeyLike {
  key: string
  repeat?: boolean
}

function keyOf(event: Event): KeyLike {
  return event instanceof KeyboardEvent ? event : { key: '' }
}

function isBareKey(event: Event, key: 'F1' | 'F10'): boolean {
  return (
    event instanceof KeyboardEvent &&
    event.key === key &&
    !event.repeat &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey
  )
}

/**
 * The menu item of a window key that Electron's roles held on Windows and Linux: F11 Toggle Full
 * Screen, Ctrl+M Minimize, and on Linux Ctrl+Q Quit (`menu_spec.rs` `shell_action` shows them).
 * Physical keys, as the menu accelerators were.
 */
export function menuShortcutOf(event: KeyboardEvent, platform: string): MenuShortcut | null {
  if (event.repeat || event.altKey || event.shiftKey || event.metaKey) return null
  if (!event.ctrlKey) return event.code === 'F11' ? 'toggleFullscreen' : null
  if (event.code === 'KeyM') return 'minimize'
  if (event.code === 'KeyQ' && platform === 'linux') return 'quit'
  return null
}

/**
 * Tells a bare Alt (pressed and released with nothing between) from an Alt chord, and reports
 * it. Escape or a blur ends a Linux menu bar the shell is showing. Returns the cleanup.
 *
 * `openDocs` serves Help > Documentation's F1 where the menu holds no accelerator: the Windows
 * menu is never attached to the window (`src-tauri/src/menu/mod.rs` `attach`), and WebView2's
 * browser keys are off (`windows/chrome.rs`).
 *
 * `shortcut` serves the window keys the menus show but hold no accelerator for. It runs a key
 * once the dispatch is over, and only one nothing on the page took (not default-prevented), as a
 * menu accelerator ran only for a key the page left unhandled. Listeners on `window` run in the
 * order they were added, so the capture phase cannot tell yet.
 */
export function watchAltMenu(
  host: AltMenuHost,
  report: {
    toggle: () => Promise<boolean>
    hide: () => Promise<unknown>
    toggleOnF10?: boolean
    openDocs?: () => void
    shortcut?: {
      of: (event: KeyboardEvent) => MenuShortcut | null
      run: (shortcut: MenuShortcut) => void
    }
  }
): () => void {
  let altDown = false
  let chord = false
  let barShown = false
  let focusEpoch = 0

  const toggle = (): void => {
    void report
      .toggle()
      .then((shown) => {
        barShown = shown
      })
      .catch((error: unknown) => log.warn('the menu did not toggle', error))
  }

  // Bubble past the recorder and focused widgets, then let later window listeners
  // (including rebound commands) claim the key before opening a native popup.
  const onF10 = (raw: Event): void => {
    if (!isBareKey(raw, 'F10')) return
    const epoch = focusEpoch
    setTimeout(() => {
      if (epoch === focusEpoch && !raw.defaultPrevented) toggle()
    }, 0)
  }

  const onKeyDown = (raw: Event): void => {
    const event = keyOf(raw)
    if (event.key === 'Alt') {
      if (!event.repeat) {
        altDown = true
        chord = false
      }
      return
    }
    if (altDown) chord = true
    const keys = report.shortcut
    const shortcut = keys && raw instanceof KeyboardEvent ? keys.of(raw) : null
    if (keys && shortcut) {
      setTimeout(() => {
        if (!raw.defaultPrevented) keys.run(shortcut)
      }, 0)
    }
    if (report.openDocs && isBareKey(raw, 'F1')) {
      raw.preventDefault()
      report.openDocs()
      return
    }
    if (event.key === 'Escape' && barShown) {
      barShown = false
      void report.hide().catch(() => undefined)
    }
  }
  const onKeyUp = (raw: Event): void => {
    const event = keyOf(raw)
    if (event.key !== 'Alt') return
    const bare = altDown && !chord
    altDown = false
    if (bare) toggle()
  }
  const cancel = (): void => {
    if (altDown) chord = true
  }
  const onBlur = (): void => {
    focusEpoch++
    altDown = false
    barShown = false
  }

  host.addEventListener('keydown', onKeyDown, true)
  if (report.toggleOnF10) host.addEventListener('keydown', onF10)
  host.addEventListener('keyup', onKeyUp, true)
  host.addEventListener('mousedown', cancel, true)
  host.addEventListener('blur', onBlur)
  return () => {
    focusEpoch++
    host.removeEventListener('keydown', onKeyDown, true)
    if (report.toggleOnF10) host.removeEventListener('keydown', onF10)
    host.removeEventListener('keyup', onKeyUp, true)
    host.removeEventListener('mousedown', cancel, true)
    host.removeEventListener('blur', onBlur)
  }
}

export function useAltMenuToggle(): void {
  useEffect(() => {
    const platform = document.documentElement.getAttribute('data-platform') ?? ''
    if (!MENU_PLATFORMS.has(platform)) return undefined
    return watchAltMenu(window, {
      toggle: () => commands.menuToggleAlt(),
      hide: () => commands.menuHideAlt(),
      toggleOnF10: platform === 'win32',
      openDocs: platform === 'win32' ? () => openLink(DOCS_URL) : undefined,
      shortcut: {
        of: (event) => menuShortcutOf(event, platform),
        run: (shortcut) => {
          commands.menuShortcut(shortcut).catch((error: unknown) => {
            log.warn('the menu shortcut did not run', { shortcut, error })
          })
        }
      }
    })
  }, [])
}

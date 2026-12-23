import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FocusEvent, KeyboardEvent } from 'react'

import {
  handleInlineRenameBlur,
  isF2RenameEvent,
  isMenuFocusSteal,
  stopInlineRenameKeyPropagation
} from './inline-rename-focus'

/** A blur event carrying `relatedTarget`, which is all the helper reads. */
function blurTo(relatedTarget: EventTarget | null): FocusEvent<HTMLElement> {
  return { relatedTarget } as unknown as FocusEvent<HTMLElement>
}

function menuItemInside(state: 'open' | 'closed'): HTMLElement {
  const content = document.createElement('div')
  content.setAttribute('role', 'menu')
  content.dataset.state = state
  const item = document.createElement('div')
  item.setAttribute('role', 'menuitem')
  content.appendChild(item)
  document.body.appendChild(content)
  return item
}

describe('isMenuFocusSteal', () => {
  it('claims a blur handed to an item of a menu that is animating out', () => {
    expect(isMenuFocusSteal(blurTo(menuItemInside('closed')))).toBe(true)
  })

  it('claims a blur handed to the closing menu content itself', () => {
    const item = menuItemInside('closed')
    expect(isMenuFocusSteal(blurTo(item.parentElement))).toBe(true)
  })

  it('leaves a menu the user is deliberately opening alone', () => {
    // Taking focus back here would fight the open menu's own focus trap.
    expect(isMenuFocusSteal(blurTo(menuItemInside('open')))).toBe(false)
  })

  it('leaves an ordinary blur alone, so it still commits', () => {
    const row = document.createElement('div')
    document.body.appendChild(row)
    expect(isMenuFocusSteal(blurTo(row))).toBe(false)
  })

  it('treats a blur with no related target as an ordinary commit', () => {
    expect(isMenuFocusSteal(blurTo(null))).toBe(false)
  })
})

describe('handleInlineRenameBlur', () => {
  afterEach(() => vi.restoreAllMocks())

  /** The blur a focused field gets, `windowFocused` saying whether the app window still has focus. */
  function blur(windowFocused: boolean) {
    const field = document.createElement('input')
    document.body.appendChild(field)
    field.focus()
    vi.spyOn(document, 'hasFocus').mockReturnValue(windowFocused)
    const commit = vi.fn()
    handleInlineRenameBlur(
      { relatedTarget: null, currentTarget: field } as unknown as FocusEvent<HTMLInputElement>,
      commit
    )
    return commit
  }

  it('keeps the field when the app window loses focus to another window', () => {
    // Chromium (WebView2 on Windows) blurs the focused field when the window is deactivated and
    // focuses it again on return; WebKit fires no `focusout` there, so React never sees it.
    expect(blur(false)).not.toHaveBeenCalled()
  })

  it('commits when focus moves elsewhere in the app', () => {
    expect(blur(true)).toHaveBeenCalledOnce()
  })
})

describe('stopInlineRenameKeyPropagation', () => {
  const press = (init: { key: string; metaKey?: boolean; ctrlKey?: boolean }) => {
    const stopPropagation = vi.fn()
    stopInlineRenameKeyPropagation({
      metaKey: false,
      ctrlKey: false,
      ...init,
      stopPropagation
    } as unknown as KeyboardEvent<HTMLInputElement>)
    return stopPropagation
  }

  it('keeps typing, Enter, Escape and Space inside the field', () => {
    for (const key of ['a', 'Enter', 'Escape', ' ', 'ArrowDown']) {
      expect(press({ key })).toHaveBeenCalled()
    }
    expect(press({ key: 'Enter', metaKey: true })).toHaveBeenCalled()
  })

  it('lets app chords reach the window shortcut listeners', () => {
    expect(press({ key: 'w', metaKey: true })).not.toHaveBeenCalled()
    expect(press({ key: 'n', ctrlKey: true })).not.toHaveBeenCalled()
  })
})

describe('isF2RenameEvent', () => {
  const f2 = (
    overrides: Partial<{
      defaultPrevented: boolean
      key: string
      metaKey: boolean
      ctrlKey: boolean
      altKey: boolean
      shiftKey: boolean
      target: EventTarget | null
    }> = {}
  ) =>
    isF2RenameEvent({
      defaultPrevented: false,
      key: 'F2',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: document.createElement('button'),
      ...overrides
    })

  it('matches unmodified F2 on an ordinary interactive target', () => {
    expect(f2()).toBe(true)
  })

  it('rejects non-F2 keys, defaultPrevented events, and modified F2 chords', () => {
    expect(f2({ key: 'Enter' })).toBe(false)
    expect(f2({ defaultPrevented: true })).toBe(false)
    expect(f2({ metaKey: true })).toBe(false)
    expect(f2({ ctrlKey: true })).toBe(false)
    expect(f2({ altKey: true })).toBe(false)
    expect(f2({ shiftKey: true })).toBe(false)
  })

  it('rejects editable targets and targets inside menus or dialogs', () => {
    expect(f2({ target: document.createElement('input') })).toBe(false)
    expect(f2({ target: document.createElement('textarea') })).toBe(false)

    const editable = document.createElement('div')
    Object.defineProperty(editable, 'isContentEditable', { value: true, configurable: true })
    expect(f2({ target: editable })).toBe(false)

    for (const role of ['menu', 'dialog', 'alertdialog']) {
      const container = document.createElement('div')
      container.setAttribute('role', role)
      const child = document.createElement('button')
      container.appendChild(child)
      document.body.appendChild(container)
      expect(f2({ target: child })).toBe(false)
      container.remove()
    }
  })
})

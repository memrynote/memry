import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { commands } from '../../../generated/bindings'
import { useAltMenuToggle, watchAltMenu, type AltMenuHost } from './alt-menu'

function host() {
  const listeners = new Map<string, EventListener>()
  const target: AltMenuHost = {
    addEventListener: (type, listener) => void listeners.set(type, listener),
    removeEventListener: (type) => void listeners.delete(type)
  }
  const fire = (type: string, event: Record<string, unknown> = {}): void =>
    listeners.get(type)?.(new KeyboardEvent(type, event))
  return { target, fire, listeners }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('watchAltMenu', () => {
  it('reports a bare Alt press and release once', async () => {
    const { target, fire } = host()
    const toggle = vi.fn(() => Promise.resolve(true))
    watchAltMenu(target, { toggle, hide: vi.fn(() => Promise.resolve()) })
    fire('keydown', { key: 'Alt' })
    fire('keydown', { key: 'Alt', repeat: true })
    fire('keyup', { key: 'Alt' })
    await settle()
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('ignores Alt held with another key or a click', () => {
    const { target, fire } = host()
    const toggle = vi.fn(() => Promise.resolve(true))
    watchAltMenu(target, { toggle, hide: vi.fn(() => Promise.resolve()) })
    fire('keydown', { key: 'Alt' })
    fire('keydown', { key: 'f' })
    fire('keyup', { key: 'Alt' })
    fire('keydown', { key: 'Alt' })
    fire('mousedown')
    fire('keyup', { key: 'Alt' })
    expect(toggle).not.toHaveBeenCalled()
  })

  it('hides a shown menu bar on Escape, once, and not after a blur', async () => {
    const { target, fire } = host()
    const hide = vi.fn(() => Promise.resolve())
    watchAltMenu(target, { toggle: () => Promise.resolve(true), hide })
    fire('keydown', { key: 'Alt' })
    fire('keyup', { key: 'Alt' })
    await settle()
    fire('keydown', { key: 'Escape' })
    fire('keydown', { key: 'Escape' })
    expect(hide).toHaveBeenCalledTimes(1)

    fire('keydown', { key: 'Alt' })
    fire('keyup', { key: 'Alt' })
    await settle()
    fire('blur')
    fire('keydown', { key: 'Escape' })
    expect(hide).toHaveBeenCalledTimes(1)
  })

  it('opens the docs on a bare F1, once per press, and cancels the key', () => {
    const { target, listeners } = host()
    const openDocs = vi.fn()
    watchAltMenu(target, { toggle: vi.fn(), hide: vi.fn(), openDocs })
    const press = (init: KeyboardEventInit): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { cancelable: true, ...init })
      listeners.get('keydown')?.(event)
      return event
    }
    expect(press({ key: 'F1' }).defaultPrevented).toBe(true)
    press({ key: 'F1', repeat: true })
    press({ key: 'F1', ctrlKey: true })
    press({ key: 'F1', shiftKey: true })
    press({ key: 'F1', altKey: true })
    press({ key: 'F1', metaKey: true })
    expect(openDocs).toHaveBeenCalledTimes(1)
  })

  it('leaves F1 alone without an openDocs report', () => {
    const { target, listeners } = host()
    watchAltMenu(target, { toggle: vi.fn(), hide: vi.fn() })
    const event = new KeyboardEvent('keydown', { key: 'F1', cancelable: true })
    listeners.get('keydown')?.(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('removes its listeners', () => {
    const { target, listeners } = host()
    const stop = watchAltMenu(target, {
      toggle: () => Promise.resolve(false),
      hide: () => Promise.resolve()
    })
    expect(listeners.size).toBe(4)
    stop()
    expect(listeners.size).toBe(0)
  })
})

describe('useAltMenuToggle', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-platform')
    vi.restoreAllMocks()
  })

  const pressF1 = (platform: string): void => {
    document.documentElement.setAttribute('data-platform', platform)
    vi.spyOn(commands, 'shellOpenLink').mockResolvedValue(null)
    const { unmount } = renderHook(() => useAltMenuToggle())
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', cancelable: true }))
    unmount()
  }

  it('opens the docs in the browser on F1 on Windows', () => {
    pressF1('win32')
    expect(commands.shellOpenLink).toHaveBeenCalledWith('https://docs.memrynote.com')
  })

  it('does not take F1 on Linux, where the menu is attached to the window', () => {
    pressF1('linux')
    expect(commands.shellOpenLink).not.toHaveBeenCalled()
  })
})

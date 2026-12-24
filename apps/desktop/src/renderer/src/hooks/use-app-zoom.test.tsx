import { commands } from '../../../generated/bindings'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runCommand, useCommandDispatcher } from '@/commands'
import { __setShortcutOverridesForTests } from '@/lib/shortcut-bindings'
import { useAppZoom } from './use-app-zoom'

const mocks = vi.hoisted(() => {
  // `isMac` is frozen when use-keyboard-shortcuts-base is first evaluated, and
  // off a Mac the matcher reads e.ctrlKey instead of e.metaKey. Stub the
  // platform before the import graph runs so ⌘ chords resolve as they do for
  // the user who reported the bug.
  Object.defineProperty(globalThis.navigator, 'platform', {
    value: 'MacIntel',
    configurable: true,
    enumerable: true
  })

  return {
    updateSettings: vi.fn(),
    settings: { zoomFactor: 1 },
    isLoading: false
  }
})

vi.mock('@/contexts/hint-mode', () => ({ hintModeActiveRef: { current: false } }))
vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({
    settings: mocks.settings,
    isLoading: mocks.isLoading,
    updateSettings: mocks.updateSettings
  })
}))

const press = (key: string, options: Partial<KeyboardEventInit> = {}): void => {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      metaKey: true,
      bubbles: true,
      cancelable: true,
      ...options
    })
  )
}

/** The zoom owner plus the app's one keyboard dispatcher, as App mounts them. */
const mountZoom = (): ReturnType<typeof renderHook> =>
  renderHook(() => {
    useCommandDispatcher()
    useAppZoom()
  })

describe('useAppZoom', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.settings = { zoomFactor: 1 }
    mocks.isLoading = false
    mocks.updateSettings.mockResolvedValue(true)
    __setShortcutOverridesForTests({})
  })

  it('#given ⌘- #then the interface shrinks one stop and the stop is persisted', () => {
    mocks.settings = { zoomFactor: 1.2 }
    mountZoom()

    press('-')

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(1.1)
    expect(mocks.updateSettings).toHaveBeenCalledWith({ zoomFactor: 1.1 })
  })

  it('#given ⌘= #then the unshifted key still zooms in', () => {
    mocks.settings = { zoomFactor: 1.2 }
    mountZoom()

    press('=')

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(1.3)
    expect(mocks.updateSettings).toHaveBeenCalledWith({ zoomFactor: 1.3 })
  })

  it('#given ⌘⇧+ #then the shifted key zooms in too', () => {
    mocks.settings = { zoomFactor: 1.2 }
    mountZoom()

    press('+', { shiftKey: true })

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(1.3)
    expect(mocks.updateSettings).toHaveBeenCalledWith({ zoomFactor: 1.3 })
  })

  it('#given ⌘0 #then the interface returns to 100%', () => {
    mocks.settings = { zoomFactor: 1.7 }
    mountZoom()

    press('0')

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(1)
    expect(mocks.updateSettings).toHaveBeenCalledWith({ zoomFactor: 1 })
  })

  it('#given the caret in a text input #then zoom still works', () => {
    mocks.settings = { zoomFactor: 1 }
    mountZoom()

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: '-', metaKey: true, bubbles: true, cancelable: true })
    )

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(0.9)
    input.remove()
  })

  it('#given a second step while the first write is in flight #then it steps from the pending zoom', async () => {
    mocks.settings = { zoomFactor: 1 }
    const writes: Array<(saved: boolean) => void> = []
    mocks.updateSettings.mockImplementation(
      () => new Promise<boolean>((resolve) => writes.push(resolve))
    )
    mountZoom()

    press('=')
    press('+', { shiftKey: true })
    press('-')

    expect(vi.mocked(commands.appSetZoomFactor).mock.calls).toEqual([[1.1], [1.2], [1.1]])
    expect(mocks.updateSettings.mock.calls).toEqual([
      [{ zoomFactor: 1.1 }],
      [{ zoomFactor: 1.2 }],
      [{ zoomFactor: 1.1 }]
    ])
    await act(async () => writes.forEach((resolve) => resolve(true)))
  })

  it('#given the writes settled #then the next step follows the saved zoom, also one set elsewhere', async () => {
    mocks.settings = { zoomFactor: 1 }
    const { rerender } = mountZoom()

    await act(async () => press('='))
    expect(commands.appSetZoomFactor).toHaveBeenLastCalledWith(1.1)

    // Settings → Appearance sets 150%; the hook re-renders with the saved value.
    mocks.settings = { zoomFactor: 1.5 }
    rerender()
    press('=')

    expect(commands.appSetZoomFactor).toHaveBeenLastCalledWith(1.6)
  })

  it('#given the settings read has not resolved #then the keystroke is dropped', () => {
    mocks.isLoading = true
    mountZoom()

    press('=')

    expect(commands.appSetZoomFactor).not.toHaveBeenCalled()
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  it('#given the largest zoom #then ⌘= holds at 200% rather than stepping past it', () => {
    mocks.settings = { zoomFactor: 2 }
    mountZoom()

    press('=')

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(2)
    expect(mocks.updateSettings).toHaveBeenCalledWith({ zoomFactor: 2 })
  })

  it('#given the smallest zoom #then ⌘- holds at 50% rather than stepping past it', () => {
    mocks.settings = { zoomFactor: 0.5 }
    mountZoom()

    press('-')

    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(0.5)
    expect(mocks.updateSettings).toHaveBeenCalledWith({ zoomFactor: 0.5 })
  })

  it('#given a bare - with no ⌘ #then nothing zooms', () => {
    mountZoom()

    press('-', { metaKey: false })

    expect(commands.appSetZoomFactor).not.toHaveBeenCalled()
  })

  it('#given the menu items #then they run the same actions as the keystrokes', async () => {
    mocks.settings = { zoomFactor: 1.2 }
    mountZoom()

    await act(() => runCommand('view.zoomIn', 'menu'))
    expect(commands.appSetZoomFactor).toHaveBeenLastCalledWith(1.3)

    await act(() => runCommand('view.zoomOut', 'menu'))
    expect(commands.appSetZoomFactor).toHaveBeenLastCalledWith(1.2)

    await act(() => runCommand('view.actualSize', 'menu'))
    expect(commands.appSetZoomFactor).toHaveBeenLastCalledWith(1)
  })

  it('#given no zoom owner mounted #then the keystroke is not consumed', () => {
    renderHook(() => useCommandDispatcher())

    const notConsumed = window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true })
    )

    expect(notConsumed).toBe(true)
    expect(commands.appSetZoomFactor).not.toHaveBeenCalled()
  })

  it('#given zoom in rebound to ⌘⌥I #then the new chord zooms and ⌘= / ⌘⇧+ no longer do', () => {
    __setShortcutOverridesForTests({
      'view.zoomIn': { key: 'i', modifiers: { meta: true, alt: true } }
    })
    mocks.settings = { zoomFactor: 1.2 }
    mountZoom()

    press('=')
    press('+', { shiftKey: true })
    expect(commands.appSetZoomFactor).not.toHaveBeenCalled()

    press('ˆ', { code: 'KeyI', altKey: true })
    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(1.3)
  })

  it('#given zoom out and actual size rebound #then they follow the new chords', () => {
    __setShortcutOverridesForTests({
      'view.zoomOut': { key: 'j', modifiers: { meta: true, shift: true } },
      'view.actualSize': { key: '9', modifiers: { meta: true } }
    })
    mocks.settings = { zoomFactor: 1.2 }
    mountZoom()

    press('-')
    press('0')
    expect(commands.appSetZoomFactor).not.toHaveBeenCalled()

    press('J', { shiftKey: true })
    expect(commands.appSetZoomFactor).toHaveBeenCalledWith(1.1)
    press('9')
    expect(commands.appSetZoomFactor).toHaveBeenLastCalledWith(1)
  })
})

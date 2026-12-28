import { events } from '../../../generated/bindings'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { windowApi } from '@/services/window-service'

import { useMouseNavButtons } from './use-mouse-nav-buttons'

const mockTabActions = vi.hoisted(() => ({
  navBack: vi.fn(),
  navForward: vi.fn()
}))

vi.mock('@/contexts/tabs', () => ({
  useTabActions: () => mockTabActions
}))

function navigate(direction: 'back' | 'forward') {
  const [notify] = vi.mocked(events.appNavigationRequestedEvent.listen).mock.calls[0]
  notify({ event: 'app-navigation-requested-event', id: 1, payload: { direction } })
}

const dispatchMouseButton = (type: string, button: number): MouseEvent => {
  const event = new MouseEvent(type, { button, bubbles: true, cancelable: true })
  act(() => {
    window.dispatchEvent(event)
  })
  return event
}

const dispatchBrowserKey = (key: string, target: EventTarget = window): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

describe('useMouseNavButtons', () => {
  beforeEach(() => {
    mockTabActions.navBack.mockClear()
    mockTabActions.navForward.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('navigates back on side-button mousedown', () => {
    renderHook(() => useMouseNavButtons())

    const event = dispatchMouseButton('mousedown', 3)

    expect(event.defaultPrevented).toBe(true)
    expect(mockTabActions.navBack).toHaveBeenCalledTimes(1)
    expect(mockTabActions.navForward).not.toHaveBeenCalled()
  })

  it('also catches side-button mouseup and auxclick fallbacks', () => {
    vi.useFakeTimers()
    renderHook(() => useMouseNavButtons())

    const mouseUp = dispatchMouseButton('mouseup', 3)
    act(() => {
      vi.advanceTimersByTime(100)
    })
    const auxClick = dispatchMouseButton('auxclick', 4)

    expect(mouseUp.defaultPrevented).toBe(true)
    expect(auxClick.defaultPrevented).toBe(true)
    expect(mockTabActions.navBack).toHaveBeenCalledTimes(1)
    expect(mockTabActions.navForward).toHaveBeenCalledTimes(1)
  })

  it('handles dedicated browser back/forward keys even inside editable content', () => {
    const editor = document.createElement('div')
    editor.contentEditable = 'true'
    document.body.append(editor)
    renderHook(() => useMouseNavButtons())

    const backEvent = dispatchBrowserKey('BrowserBack', editor)
    const forwardEvent = dispatchBrowserKey('BrowserForward', editor)

    expect(backEvent.defaultPrevented).toBe(true)
    expect(forwardEvent.defaultPrevented).toBe(true)
    expect(mockTabActions.navBack).toHaveBeenCalledTimes(1)
    expect(mockTabActions.navForward).toHaveBeenCalledTimes(1)

    editor.remove()
  })

  it('subscribes to native app navigation commands through the shell event', async () => {
    const unsubscribe = vi.fn()
    vi.mocked(events.appNavigationRequestedEvent.listen).mockResolvedValue(unsubscribe)

    const { unmount } = renderHook(() => useMouseNavButtons())

    expect(events.appNavigationRequestedEvent.listen).toHaveBeenCalledTimes(1)

    act(() => {
      navigate('forward')
    })

    expect(mockTabActions.navForward).toHaveBeenCalledTimes(1)

    unmount()
    // The Tauri listener is released once its registration settles.
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1))
  })

  it('steps once for a press whose mouseup arrives 120 ms after its mousedown (#7356)', () => {
    vi.useFakeTimers()
    renderHook(() => useMouseNavButtons())

    const press = (): void => {
      dispatchMouseButton('mousedown', 3)
      act(() => {
        vi.advanceTimersByTime(120)
      })
      dispatchMouseButton('mouseup', 3)
      dispatchMouseButton('auxclick', 3)
    }

    press()
    expect(mockTabActions.navBack).toHaveBeenCalledTimes(1)

    press()
    expect(mockTabActions.navBack).toHaveBeenCalledTimes(2)
  })

  describe('on Windows', () => {
    beforeEach(() => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true })
    })

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'platform')
    })

    it('hands side buttons and browser keys to the shell event instead of navigating (#7358)', () => {
      const requestNavigation = vi
        .spyOn(windowApi, 'requestNavigation')
        .mockImplementation(() => undefined)
      renderHook(() => useMouseNavButtons())

      dispatchMouseButton('mousedown', 3)
      dispatchMouseButton('mouseup', 3)
      dispatchMouseButton('auxclick', 3)
      dispatchBrowserKey('BrowserForward')

      expect(requestNavigation.mock.calls).toEqual([['back'], ['forward']])
      expect(mockTabActions.navBack).not.toHaveBeenCalled()
      expect(mockTabActions.navForward).not.toHaveBeenCalled()

      act(() => {
        navigate('back')
      })
      expect(mockTabActions.navBack).toHaveBeenCalledTimes(1)
    })
  })
})

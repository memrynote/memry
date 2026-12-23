import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useResizablePanel } from './use-resizable-panel'

const KEY = 'test-panel-width'
const OPTIONS = { storageKey: KEY, defaultPx: 400, minPx: 300, maxPx: 600 }

function resizeWindow(innerWidth: number): void {
  act(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth })
    window.dispatchEvent(new Event('resize'))
  })
}

describe('useResizablePanel', () => {
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    localStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 })
  })

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
    localStorage.clear()
  })

  it('caps the width while the window is narrow without overwriting the saved width', () => {
    localStorage.setItem(KEY, '480')
    const { result } = renderHook(() => useResizablePanel(OPTIONS))
    expect(result.current.width).toBe(480)

    resizeWindow(800)
    expect(result.current.width).toBe(320)
    expect(localStorage.getItem(KEY)).toBe('480')

    resizeWindow(1600)
    expect(result.current.width).toBe(480)
    expect(localStorage.getItem(KEY)).toBe('480')
  })

  it('persists a finished drag', () => {
    const { result } = renderHook(() => useResizablePanel(OPTIONS))
    act(() => result.current.setIsResizing(true))
    act(() => result.current.setWidth(500))
    expect(localStorage.getItem(KEY)).not.toBe('500')

    act(() => result.current.setIsResizing(false))
    expect(result.current.width).toBe(500)
    expect(localStorage.getItem(KEY)).toBe('500')
  })

  it('falls back to the default for a non-numeric saved value', () => {
    localStorage.setItem(KEY, 'wide')
    const { result } = renderHook(() => useResizablePanel(OPTIONS))
    expect(result.current.width).toBe(400)
  })

  it('clamps an out-of-range saved value into [min, max]', () => {
    localStorage.setItem(KEY, '9000')
    const wide = renderHook(() => useResizablePanel(OPTIONS))
    expect(wide.result.current.width).toBe(600)
    wide.unmount()

    localStorage.setItem(KEY, '10')
    const narrow = renderHook(() => useResizablePanel(OPTIONS))
    expect(narrow.result.current.width).toBe(300)
  })
})

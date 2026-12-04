import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HOUR_HEIGHT } from './time-grid-constants'
import { useScrollToCurrentTime } from './use-scroll-to-current-time'

function gridScroller(): { current: HTMLDivElement } {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 0 })
  return { current: el }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useScrollToCurrentTime', () => {
  it('opens a grid showing today at the row of the current hour', () => {
    vi.setSystemTime(new Date(2026, 0, 15, 9, 30))
    const ref = gridScroller()

    renderHook(() => useScrollToCurrentTime(ref, true, 'calendar:day'))

    expect(ref.current.scrollTop).toBe(9.5 * HOUR_HEIGHT)
  })

  it('opens a grid without today at the 07:00 row', () => {
    vi.setSystemTime(new Date(2026, 0, 15, 9, 30))
    const ref = gridScroller()

    renderHook(() => useScrollToCurrentTime(ref, false, 'calendar:week'))

    expect(ref.current.scrollTop).toBe(7 * HOUR_HEIGHT)
  })
})

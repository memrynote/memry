import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { whenIdle } from './idle-callback'

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame']
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('whenIdle without requestIdleCallback (WebKit)', () => {
  it('runs the timeout after the first paint, not during the mount', () => {
    expect(window.requestIdleCallback).toBeUndefined()
    const callback = vi.fn()
    whenIdle(callback, { timeout: 2000 })
    expect(callback).not.toHaveBeenCalled()

    // The 2 s count starts at the frame, so a timer started at the call would already have run.
    vi.advanceTimersToNextFrame()
    vi.advanceTimersByTime(1999)
    expect(callback).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(callback).toHaveBeenCalledOnce()
  })

  it.each([
    ['before the first paint', () => {}],
    ['after the first paint', () => vi.advanceTimersToNextFrame()]
  ])('never runs once cancelled %s', (_when, advance) => {
    const callback = vi.fn()
    const cancel = whenIdle(callback, { timeout: 2000 })
    advance()
    cancel()
    vi.advanceTimersToNextFrame()
    vi.advanceTimersByTime(10_000)
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('whenIdle with requestIdleCallback (WebView2)', () => {
  it('hands the callback and timeout to the native idle callback, and cancels it there', () => {
    let idle: IdleRequestCallback | undefined
    const requestIdleCallback = vi.fn((cb: IdleRequestCallback) => {
      idle = cb
      return 7
    })
    const cancelIdleCallback = vi.fn()
    vi.stubGlobal('requestIdleCallback', requestIdleCallback)
    vi.stubGlobal('cancelIdleCallback', cancelIdleCallback)
    const callback = vi.fn()

    const cancel = whenIdle(callback, { timeout: 2000 })
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 2000 })
    vi.advanceTimersToNextFrame()
    vi.advanceTimersByTime(10_000)
    expect(callback).not.toHaveBeenCalled()

    idle?.({ didTimeout: false, timeRemaining: () => 10 })
    expect(callback).toHaveBeenCalledOnce()
    cancel()
    expect(cancelIdleCallback).toHaveBeenCalledWith(7)
  })
})

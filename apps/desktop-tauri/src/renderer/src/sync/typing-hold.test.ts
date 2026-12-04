import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TypingHold } from './typing-hold'

const logError = vi.hoisted(() => vi.fn())

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: logError,
    verbose: vi.fn(),
    log: vi.fn()
  })
}))

beforeEach(() => {
  vi.useFakeTimers()
  logError.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('TypingHold.feed', () => {
  it('rethrows a failing apply and still releases: listeners replay and settled() resolves', async () => {
    const hold = new TypingHold()
    hold.hold(1, 10_000)
    const replayed = vi.fn()
    hold.onRelease(replayed)
    let settled = false
    void hold.settled().then(() => {
      settled = true
    })

    expect(() =>
      hold.feed(() => {
        throw new Error('applyUpdate failed')
      })
    ).toThrow('applyUpdate failed')

    await Promise.resolve()
    expect(replayed).toHaveBeenCalledTimes(1)
    expect(settled).toBe(true)
    expect(hold.held).toBe(false)
    expect(hold.feedingEdit).toBe(false)
  })

  it('runs every listener after its apply', () => {
    const hold = new TypingHold()
    const order: string[] = []
    hold.onRelease(() => order.push('listener'))
    hold.feed(() => {
      order.push(`apply feeding=${hold.feedingEdit}`)
    })
    expect(order).toEqual(['apply feeding=true', 'listener'])
  })
})

describe('TypingHold release listeners', () => {
  it('a throwing listener does not stop the later ones, and is logged', () => {
    const hold = new TypingHold()
    const later = vi.fn()
    const failure = new Error('replay failed')
    hold.onRelease(() => {
      throw failure
    })
    hold.onRelease(later)

    hold.hold(1, 10_000)
    expect(() => hold.release(1)).not.toThrow()
    expect(later).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ error: failure })
    )

    hold.feed(() => undefined)
    expect(later).toHaveBeenCalledTimes(2)
    expect(logError).toHaveBeenCalledTimes(2)
  })

  it('a throwing listener does not hide the apply error of a feed', () => {
    const hold = new TypingHold()
    const later = vi.fn()
    hold.onRelease(() => {
      throw new Error('replay failed')
    })
    hold.onRelease(later)
    expect(() =>
      hold.feed(() => {
        throw new Error('applyUpdate failed')
      })
    ).toThrow('applyUpdate failed')
    expect(later).toHaveBeenCalledTimes(1)
  })
})

describe('TypingHold hold and release', () => {
  it('the release of an earlier barrier ends nothing', () => {
    const hold = new TypingHold()
    const listener = vi.fn()
    hold.onRelease(listener)
    hold.hold(1, 10_000)
    hold.hold(2, 10_000)
    hold.release(1)
    expect(hold.held).toBe(true)
    expect(listener).not.toHaveBeenCalled()
    hold.release(2)
    expect(hold.held).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('a second hold re-arms the deadline instead of keeping the first', () => {
    const hold = new TypingHold()
    const listener = vi.fn()
    hold.onRelease(listener)
    hold.hold(1, 100)
    hold.hold(1, 1_000)
    vi.advanceTimersByTime(999)
    expect(hold.held).toBe(true)
    expect(listener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(hold.held).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('the deadline releases the hold and tells the listeners once', () => {
    const hold = new TypingHold()
    const listener = vi.fn()
    hold.onRelease(listener)
    hold.hold(1, 100)
    vi.advanceTimersByTime(100)
    expect(hold.held).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    hold.release(1)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('TypingHold compositions', () => {
  it('whenNotComposing resolves true at once with no composition', async () => {
    await expect(new TypingHold().whenNotComposing(100)).resolves.toBe(true)
  })

  it('whenNotComposing resolves true 50 ms after the composition ends', async () => {
    const hold = new TypingHold()
    hold.compositionStarted()
    let result: boolean | undefined
    void hold.whenNotComposing(10_000).then((ended) => {
      result = ended
    })
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(49)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toBe(true)
  })

  it('whenNotComposing resolves false at its deadline while a composition still runs', async () => {
    const hold = new TypingHold()
    hold.compositionStarted()
    let result: boolean | undefined
    void hold.whenNotComposing(200).then((ended) => {
      result = ended
    })
    await vi.advanceTimersByTimeAsync(199)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toBe(false)
  })

  it('a composition running at hold start stays taken past its end, until the next one starts', () => {
    const hold = new TypingHold()
    hold.compositionStarted()
    hold.hold(1, 10_000)
    expect(hold.takesComposition).toBe(true)
    hold.compositionEnded()
    expect(hold.takesComposition).toBe(true)
    hold.compositionStarted()
    expect(hold.takesComposition).toBe(false)
  })
})

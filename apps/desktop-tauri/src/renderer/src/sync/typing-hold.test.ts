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

  it('whenNotComposing does not resolve during a second composition started inside the 50 ms settle window', async () => {
    const hold = new TypingHold()
    hold.compositionStarted()
    let result: boolean | undefined
    void hold.whenNotComposing(10_000).then((ended) => {
      result = ended
    })
    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(20)
    hold.compositionStarted()
    await vi.advanceTimersByTimeAsync(100)
    expect(result).toBeUndefined()

    hold.compositionEnded()
    await vi.advanceTimersByTimeAsync(49)
    expect(result).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toBe(true)
  })

  it('tracks composing through the 50 ms settle window and runs settled listeners before cleanup', () => {
    const hold = new TypingHold()
    const order: string[] = []
    hold.onAfterCompositionSettled(() => order.push(`cleanup composing=${hold.composing}`))
    hold.onCompositionSettled(() => order.push(`settled composing=${hold.composing}`))

    expect(hold.composing).toBe(false)
    hold.compositionStarted()
    expect(hold.composing).toBe(true)
    hold.compositionEnded(true)
    expect(hold.composing).toBe(true)

    vi.advanceTimersByTime(49)
    expect(hold.composing).toBe(true)
    expect(order).toEqual([])

    vi.advanceTimersByTime(1)
    expect(hold.composing).toBe(false)
    expect(order).toEqual(['settled composing=false', 'cleanup composing=false'])
  })

  it('compositionEnded(false) settles synchronously without waiting 50 ms, and is a no-op when idle', async () => {
    const hold = new TypingHold()
    const settled = vi.fn()
    hold.onCompositionSettled(settled)

    hold.compositionEnded(false)
    expect(settled).not.toHaveBeenCalled()

    hold.compositionStarted()
    let waited: boolean | undefined
    void hold.whenNotComposing(200).then((ended) => {
      waited = ended
    })
    hold.compositionEnded(false)
    expect(hold.composing).toBe(false)
    expect(settled).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(waited).toBe(true)
    await expect(hold.whenNotComposing(0)).resolves.toBe(true)
  })

  it('brackets feed and applyDeferred with before/after hooks and isolates throwing listeners', () => {
    const hold = new TypingHold()
    const events: string[] = []
    const failure = new Error('listener boom')
    hold.onBeforeFeed(() => {
      throw failure
    })
    hold.onBeforeFeed((external) => events.push(`before:${external}`))
    hold.onAfterFeed((external) => events.push(`after:${external}`))
    hold.onRelease(() => events.push('release'))

    hold.applyDeferred(() => events.push(`applyDeferred feeding=${hold.feedingEdit}`))
    hold.feed(() => events.push(`feed feeding=${hold.feedingEdit}`))

    expect(events).toEqual([
      'before:false',
      'applyDeferred feeding=false',
      'after:false',
      'before:true',
      'feed feeding=true',
      'after:true',
      'release'
    ])
    expect(logError).toHaveBeenCalledTimes(2)
  })

  it('tracks active composer ownership so another owner cannot end or steal an active composition', () => {
    const hold = new TypingHold()
    const paneA = Symbol('paneA')
    const paneB = Symbol('paneB')
    const settled = vi.fn()
    hold.onCompositionSettled(settled)

    hold.compositionStarted(paneA)
    expect(hold.isActiveComposer(paneA)).toBe(true)
    expect(hold.isActiveComposer(paneB)).toBe(false)
    expect(hold.canEndComposition(paneB)).toBe(false)

    // Non-owner end is ignored.
    hold.compositionEnded(false, paneB)
    expect(hold.composing).toBe(true)
    expect(settled).not.toHaveBeenCalled()

    // Handoff inside 50 ms settle window transfers ownership to paneB.
    hold.compositionEnded(true, paneA)
    vi.advanceTimersByTime(20)
    hold.compositionStarted(paneB)
    expect(hold.isActiveComposer(paneA)).toBe(false)
    expect(hold.isActiveComposer(paneB)).toBe(true)

    // Stale paneA unmount cannot end paneB's composition.
    hold.compositionEnded(false, paneA)
    expect(hold.composing).toBe(true)
    expect(settled).not.toHaveBeenCalled()

    // paneB settles and clears active owner.
    hold.compositionEnded(true, paneB)
    vi.advanceTimersByTime(50)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(hold.composing).toBe(false)
    expect(hold.isActiveComposer(paneB)).toBe(false)
  })
})

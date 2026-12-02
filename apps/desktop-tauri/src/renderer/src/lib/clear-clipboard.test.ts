import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ClearClipboard from './clear-clipboard'

const PHRASE = 'alpha beta gamma'

// One clipboard behind both APIs: the webview's async write and the native read.
const board = vi.hoisted(() => ({ text: '' }))
const read = vi.hoisted(() => vi.fn<() => Promise<string>>())

const warn = vi.hoisted(() => vi.fn())

vi.mock('../../../generated/bindings', () => ({
  commands: { shellClipboardReadText: read }
}))
vi.mock('./logger', () => ({ createLogger: () => ({ warn }) }))

const writeText = vi.fn<(text: string) => Promise<void>>()

// Fresh module state per test: the clear is a singleton, armed listeners included.
async function load(): Promise<typeof ClearClipboard> {
  vi.resetModules()
  return import('./clear-clipboard')
}

describe('scheduleClipboardClear', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    board.text = PHRASE
    read.mockReset().mockImplementation(async () => board.text)
    warn.mockReset()
    writeText.mockReset().mockImplementation(async (text) => {
      board.text = text
    })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('clears the phrase inside the first gesture after the delay, not before', async () => {
    const { scheduleClipboardClear } = await load()
    scheduleClipboardClear(PHRASE, 30_000)

    await vi.advanceTimersByTimeAsync(29_999)
    window.dispatchEvent(new PointerEvent('pointerdown'))
    expect(board.text).toBe(PHRASE)

    await vi.advanceTimersByTimeAsync(1)
    expect(writeText).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    // Called within the dispatch: WebKit grants the write only inside the gesture.
    expect(writeText).toHaveBeenCalledWith('')
    await vi.advanceTimersByTimeAsync(0)
    expect(board.text).toBe('')

    window.dispatchEvent(new PointerEvent('pointerdown'))
    expect(writeText).toHaveBeenCalledTimes(1)
  })

  it('leaves text the user copied in the meantime alone', async () => {
    const { scheduleClipboardClear } = await load()
    scheduleClipboardClear(PHRASE, 30_000)
    board.text = 'grocery list'

    await vi.advanceTimersByTimeAsync(30_000)
    window.dispatchEvent(new PointerEvent('pointerdown'))

    expect(writeText).not.toHaveBeenCalled()
    expect(board.text).toBe('grocery list')
  })

  it('clears at the next gesture when the clipboard cannot be read', async () => {
    const { scheduleClipboardClear } = await load()
    read.mockRejectedValue(new Error('read denied'))
    scheduleClipboardClear(PHRASE, 30_000)

    await vi.advanceTimersByTimeAsync(30_000)
    window.dispatchEvent(new PointerEvent('pointerdown'))

    expect(writeText).toHaveBeenCalledWith('')
    expect(warn).toHaveBeenCalledWith(
      'clipboard read failed; clearing at the next gesture',
      expect.any(Error)
    )
  })

  it('logs a refused write instead of rejecting', async () => {
    const { scheduleClipboardClear } = await load()
    const refusal = new DOMException('not allowed', 'NotAllowedError')
    writeText.mockRejectedValue(refusal)
    scheduleClipboardClear(PHRASE, 30_000)

    await vi.advanceTimersByTimeAsync(30_000)
    window.dispatchEvent(new PointerEvent('pointerdown'))
    await vi.advanceTimersByTimeAsync(0)

    expect(warn).toHaveBeenCalledWith('clipboard clear refused', refusal)
  })

  it('clears inside a handler gesture once due, and hurries the check before that', async () => {
    const { scheduleClipboardClear, clearClipboardInGesture } = await load()
    scheduleClipboardClear(PHRASE, 30_000)

    clearClipboardInGesture()
    expect(writeText).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)

    // A screen reader's click arrives with no pointerdown or keydown before it.
    clearClipboardInGesture()
    expect(writeText).toHaveBeenCalledWith('')
  })
})

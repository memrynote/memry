import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { commands } from '../../../../generated/bindings'
import { RecoveryPhraseDisplay } from './recovery-phrase-display'

const PHRASE = 'alpha beta gamma'

// One clipboard behind both APIs: the webview's async write and the native read.
let board = ''
const writeText = vi.fn<(text: string) => Promise<void>>()

function renderDisplay(onContinue = vi.fn()) {
  return render(<RecoveryPhraseDisplay phrase={PHRASE} onContinue={onContinue} />)
}

async function copyPhrase(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: /copy/i }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(board).toBe(PHRASE)
}

describe('RecoveryPhraseDisplay clipboard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    board = 'grocery list'
    writeText.mockReset().mockImplementation(async (text) => {
      board = text
    })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    vi.spyOn(commands, 'shellClipboardReadText').mockImplementation(async () => board)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('clears the copied phrase at the first click after 30 seconds', async () => {
    renderDisplay()
    await copyPhrase()

    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(board).toBe(PHRASE)
    fireEvent.pointerDown(document.body)
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(board).toBe('')
  })

  it('leaves the clipboard alone when the phrase was never copied', async () => {
    const { unmount } = renderDisplay()

    fireEvent.click(screen.getByRole('button', { name: /saved/i }))
    unmount()
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    fireEvent.pointerDown(document.body)

    expect(writeText).not.toHaveBeenCalled()
    expect(board).toBe('grocery list')
  })
})

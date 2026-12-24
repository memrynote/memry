import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { RecoveryPhraseDisplay } from './recovery-phrase-display'

const PHRASE = 'alpha beta gamma'

const mocks = vi.hoisted(() => ({
  writePhrase: vi.fn<(text: string) => Promise<null>>(),
  clearPhrase: vi.fn<() => Promise<null>>(),
  warn: vi.fn()
}))

vi.mock('../../../../generated/bindings', () => ({
  commands: {
    clipboardWriteSensitive: mocks.writePhrase,
    clipboardClearSensitive: mocks.clearPhrase
  }
}))
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: mocks.warn }) }))

// The happy path (copy, Saved, unmount) is in sync-onboarding.test.tsx; these are the refusals.
describe('RecoveryPhraseDisplay clipboard failures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.writePhrase.mockResolvedValue(null)
    mocks.clearPhrase.mockResolvedValue(null)
  })

  it('logs a refused copy and does not say Copied', async () => {
    const refusal = { kind: 'internal', code: 'clipboard_write', message: 'no clipboard' }
    mocks.writePhrase.mockRejectedValue(refusal)
    render(<RecoveryPhraseDisplay phrase={PHRASE} onContinue={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: /copy recovery phrase/i }))
    await act(async () => {})

    expect(mocks.warn).toHaveBeenCalledWith('the recovery phrase was not copied', refusal)
    expect(screen.queryByRole('button', { name: /recovery phrase copied/i })).toBeNull()
  })

  it('logs a refused clear instead of rejecting', async () => {
    const refusal = { kind: 'internal', code: 'clipboard_write', message: 'clear refused' }
    mocks.clearPhrase.mockRejectedValue(refusal)
    const onContinue = vi.fn()
    render(<RecoveryPhraseDisplay phrase={PHRASE} onContinue={onContinue} />)

    fireEvent.click(screen.getByRole('button', { name: /saved/i }))
    await act(async () => {})

    expect(onContinue).toHaveBeenCalledOnce()
    expect(mocks.warn).toHaveBeenCalledWith('the recovery phrase was not cleared', refusal)
  })
})

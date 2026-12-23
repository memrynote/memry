import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EncryptionSetupModal } from './encryption-setup-modal'

const phrase = Array.from({ length: 24 }, (_, i) => `word${i + 1}`).join(' ')

const mocks = vi.hoisted(() => {
  const authState: {
    status: string
    email: string
    deviceId: string
    encryptionState: 'setup-needed' | 'unlock-needed' | 'ready' | 'not-required'
    billingPlan: string | null
    encryptionPromptOpen: boolean
    encryptionPromptDismissedForSession: boolean
  } = {
    status: 'authenticated',
    email: 'kaan@example.com',
    deviceId: 'device-1',
    encryptionState: 'setup-needed',
    billingPlan: 'pro',
    encryptionPromptOpen: true,
    encryptionPromptDismissedForSession: false
  }
  return {
    authState,
    dismissEncryptionPrompt: vi.fn(),
    markEncryptionReady: vi.fn(),
    markEncryptionUnlockNeeded: vi.fn(),
    linkViaRecovery: vi.fn(),
    beginEncryptionSetup: vi.fn(),
    completeEncryptionSetup: vi.fn(),
    cancelEncryptionSetup: vi.fn(),
    triggerSync: vi.fn(),
    clipboardClearSensitive: vi.fn()
  }
})

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
  })
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    state: mocks.authState,
    dismissEncryptionPrompt: mocks.dismissEncryptionPrompt,
    markEncryptionReady: mocks.markEncryptionReady,
    markEncryptionUnlockNeeded: mocks.markEncryptionUnlockNeeded,
    linkViaRecovery: mocks.linkViaRecovery
  })
}))

vi.mock('@/services/auth-service', () => ({
  SETUP_CONFLICT: 'account-setup-conflict',
  authService: {
    beginEncryptionSetup: mocks.beginEncryptionSetup,
    completeEncryptionSetup: mocks.completeEncryptionSetup,
    cancelEncryptionSetup: mocks.cancelEncryptionSetup
  }
}))

vi.mock('@/services/sync-service', () => ({
  syncService: {
    triggerSync: mocks.triggerSync
  }
}))

vi.mock('../../../../generated/bindings', () => ({
  commands: {
    clipboardClearSensitive: mocks.clipboardClearSensitive
  }
}))

vi.mock('./recovery-phrase-display', () => ({
  RecoveryPhraseDisplay: ({
    phrase: p,
    onContinue
  }: {
    phrase: string
    onContinue: () => void
  }) => (
    <div>
      <span data-testid="mock-display-phrase">{p}</span>
      <button type="button" onClick={onContinue}>
        saved-phrase
      </button>
    </div>
  )
}))

vi.mock('./recovery-phrase-confirm', () => ({
  RecoveryPhraseConfirm: ({
    phrase: p,
    onConfirmed,
    onBack,
    isSubmitting
  }: {
    phrase: string
    onConfirmed: () => void
    onBack: () => void
    isSubmitting?: boolean
  }) => (
    <div>
      <span data-testid="mock-confirm-phrase">{p}</span>
      <button type="button" disabled={isSubmitting} onClick={onConfirmed}>
        confirm-words
      </button>
      <button type="button" disabled={isSubmitting} onClick={onBack}>
        back-to-phrase
      </button>
    </div>
  )
}))

vi.mock('./recovery-phrase-input', () => ({
  RecoveryPhraseInput: ({
    onSubmit,
    onBack,
    error,
    isLoading
  }: {
    onSubmit: (p: string) => void
    onBack: () => void
    error: string | null
    isLoading: boolean
  }) => (
    <div>
      {error && <p role="alert">{error}</p>}
      <button type="button" disabled={isLoading} onClick={() => onSubmit(phrase)}>
        submit-recovery
      </button>
      <button type="button" disabled={isLoading} onClick={onBack}>
        back-to-unlock
      </button>
    </div>
  )
}))

vi.mock('./linking-code-entry', () => ({
  LinkingCodeEntry: ({
    onLinked,
    onBack
  }: {
    onLinked: (sessionId: string, code?: string) => void
    onBack: () => void
  }) => (
    <div>
      <button type="button" onClick={() => onLinked('sess-1', '123456')}>
        submit-qr-code
      </button>
      <button type="button" onClick={onBack}>
        back-from-qr
      </button>
    </div>
  )
}))

vi.mock('./linking-pending', () => ({
  LinkingPending: ({
    sessionId,
    onComplete,
    onCancel
  }: {
    sessionId: string
    onComplete: () => void
    onCancel: () => void
  }) => (
    <div>
      <span>pending:{sessionId}</span>
      <button type="button" onClick={onComplete}>
        approve-qr
      </button>
      <button type="button" onClick={onCancel}>
        cancel-qr
      </button>
    </div>
  )
}))

vi.mock('./vault-picker-step', () => ({
  VaultPickerStep: ({ sessionId }: { sessionId: string }) => <div>picker:{sessionId}</div>
}))

vi.mock('./qr-linking', () => ({
  QrLinking: ({ onCancel }: { onCancel: () => void }) => (
    <div data-testid="mock-qr-linking">
      <button type="button" onClick={onCancel}>
        close-qr
      </button>
    </div>
  )
}))

describe('EncryptionSetupModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authState.encryptionState = 'setup-needed'
    mocks.authState.billingPlan = 'pro'
    mocks.beginEncryptionSetup.mockResolvedValue({ success: true, phrase })
    mocks.completeEncryptionSetup.mockResolvedValue({ success: true, deviceId: 'dev-ready' })
    mocks.cancelEncryptionSetup.mockResolvedValue({ success: true })
    mocks.linkViaRecovery.mockResolvedValue({ deviceId: 'dev-unlocked' })
    mocks.triggerSync.mockResolvedValue({ success: true })
    mocks.clipboardClearSensitive.mockResolvedValue(null)
  })

  it('runs the full Mode A setup flow (intro -> display -> confirm -> done + inline QR)', async () => {
    render(<EncryptionSetupModal />)

    expect(screen.getByTestId('encryption-setup-modal')).toBeInTheDocument()
    expect(
      screen.getByText('encryptionSetup.intro.titleWithPlan:{"plan":"Pro"}')
    ).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('encryption-setup-create'))
    await waitFor(() => expect(mocks.beginEncryptionSetup).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('mock-display-phrase')).toHaveTextContent(phrase)

    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    expect(screen.getByTestId('mock-confirm-phrase')).toHaveTextContent(phrase)

    fireEvent.click(screen.getByRole('button', { name: 'confirm-words' }))
    await waitFor(() => expect(mocks.completeEncryptionSetup).toHaveBeenCalledTimes(1))
    expect(mocks.clipboardClearSensitive).toHaveBeenCalledTimes(1)
    expect(mocks.markEncryptionReady).toHaveBeenCalledWith('dev-ready', { keepPromptOpen: true })
    expect(screen.getByTestId('encryption-setup-step-done')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('encryption-setup-link-qr'))
    expect(screen.getByTestId('mock-qr-linking')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'close-qr' }))
    expect(screen.getByTestId('encryption-setup-step-done')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('encryption-setup-done'))
    expect(mocks.markEncryptionReady).toHaveBeenLastCalledWith()
  })

  it('uses the default title when billingPlan is null or free', () => {
    mocks.authState.billingPlan = null
    render(<EncryptionSetupModal />)
    expect(screen.getByText('encryptionSetup.intro.titleDefault')).toBeInTheDocument()
  })

  it('keeps the phrase and offers Retry on transient completion failure', async () => {
    mocks.completeEncryptionSetup
      .mockResolvedValueOnce({ success: false, error: 'temporary network error' })
      .mockResolvedValueOnce({ success: true, deviceId: 'dev-retry' })

    render(<EncryptionSetupModal />)
    fireEvent.click(screen.getByTestId('encryption-setup-create'))
    await screen.findByTestId('mock-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-words' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('temporary network error')
    expect(screen.getByTestId('mock-confirm-phrase')).toHaveTextContent(phrase)

    fireEvent.click(screen.getByTestId('encryption-setup-retry'))
    await waitFor(() =>
      expect(screen.getByTestId('encryption-setup-step-done')).toBeInTheDocument()
    )
    expect(mocks.completeEncryptionSetup).toHaveBeenCalledTimes(2)
  })

  it('switches into Mode B Unlock with a calm conflict notice on 409 SETUP_CONFLICT', async () => {
    mocks.completeEncryptionSetup.mockResolvedValueOnce({
      success: false,
      error: 'conflict',
      errorCode: 'account-setup-conflict'
    })

    render(<EncryptionSetupModal />)
    fireEvent.click(screen.getByTestId('encryption-setup-create'))
    await screen.findByTestId('mock-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-words' }))

    await waitFor(() =>
      expect(screen.getByTestId('encryption-setup-step-unlock-choice')).toBeInTheDocument()
    )
    expect(mocks.markEncryptionUnlockNeeded).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('encryption-setup-conflict-notice')).toBeInTheDocument()
  })

  it('supports Mode B Unlock via 24-word recovery phrase and via QR linking', async () => {
    mocks.authState.encryptionState = 'unlock-needed'
    const { unmount } = render(<EncryptionSetupModal />)

    expect(screen.getByTestId('encryption-setup-step-unlock-choice')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('encryption-unlock-recovery'))
    fireEvent.click(screen.getByRole('button', { name: 'submit-recovery' }))

    await waitFor(() => expect(mocks.linkViaRecovery).toHaveBeenCalledWith(phrase))
    expect(mocks.markEncryptionReady).toHaveBeenCalledWith('dev-unlocked')
    expect(mocks.triggerSync).toHaveBeenCalledTimes(1)
    unmount()

    vi.clearAllMocks()
    render(<EncryptionSetupModal />)
    fireEvent.click(screen.getByTestId('encryption-unlock-qr'))
    fireEvent.click(screen.getByRole('button', { name: 'submit-qr-code' }))
    expect(screen.getByText('pending:sess-1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'approve-qr' }))
    expect(mocks.markEncryptionReady).toHaveBeenCalledWith(undefined)
    expect(mocks.triggerSync).toHaveBeenCalledTimes(1)
  })

  it('calls dismissEncryptionPrompt on Not now and blocks Escape while submitting', async () => {
    let finishComplete: (val: { success: true; deviceId: string }) => void = () => {}
    mocks.completeEncryptionSetup.mockReturnValueOnce(
      new Promise((resolve) => {
        finishComplete = resolve
      })
    )
    const { unmount } = render(<EncryptionSetupModal />)

    fireEvent.click(screen.getByTestId('encryption-setup-not-now'))
    expect(mocks.dismissEncryptionPrompt).toHaveBeenCalledTimes(1)
    unmount()

    vi.clearAllMocks()
    render(<EncryptionSetupModal />)
    fireEvent.click(screen.getByTestId('encryption-setup-create'))
    await screen.findByTestId('mock-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-words' }))

    fireEvent.keyDown(screen.getByTestId('encryption-setup-modal'), { key: 'Escape' })
    expect(mocks.dismissEncryptionPrompt).not.toHaveBeenCalled()

    await act(async () => {
      finishComplete({ success: true, deviceId: 'dev-done' })
    })
    expect(screen.getByTestId('encryption-setup-step-done')).toBeInTheDocument()
  })
})

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initialDraft, type WizardState } from '../wizard-model'
import { AccountStep } from './account-step'
import { RecoveryStep } from './recovery-step'

const phrase = Array.from({ length: 24 }, (_, i) => `word${i + 1}`).join(' ')

const mocks = vi.hoisted(() => {
  const authState: {
    status: 'unauthenticated' | 'authenticating' | 'authenticated'
    wizardStep: string
    email: string
    encryptionState: 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready'
    billingPlan: string | null
  } = {
    status: 'unauthenticated',
    wizardStep: 'sign-in',
    email: 'kaan@example.com',
    encryptionState: 'not-required',
    billingPlan: null
  }
  return {
    auth: {
      state: authState,
      dismissEncryptionPrompt: vi.fn(),
      markEncryptionReady: vi.fn(),
      markEncryptionUnlockNeeded: vi.fn(),
      linkViaRecovery: vi.fn()
    },
    beginEncryptionSetup: vi.fn(),
    completeEncryptionSetup: vi.fn(),
    cancelEncryptionSetup: vi.fn(),
    clipboardClearSensitive: vi.fn()
  }
})

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => mocks.auth
}))

vi.mock('@/services/auth-service', () => ({
  SETUP_CONFLICT: 'account-setup-conflict',
  authService: {
    beginEncryptionSetup: mocks.beginEncryptionSetup,
    completeEncryptionSetup: mocks.completeEncryptionSetup,
    cancelEncryptionSetup: mocks.cancelEncryptionSetup
  }
}))

vi.mock('../../../../../generated/bindings', () => ({
  commands: {
    clipboardClearSensitive: mocks.clipboardClearSensitive
  }
}))

vi.mock('@/pages/settings/setup-wizard', () => ({
  SetupWizard: () => <div data-testid="stub-setup-wizard" />
}))

vi.mock('@/components/sync/recovery-phrase-display', () => ({
  RecoveryPhraseDisplay: ({
    phrase: p,
    onContinue
  }: {
    phrase: string
    onContinue: () => void
  }) => (
    <div>
      <span data-testid="recovery-display-phrase">{p}</span>
      <button type="button" onClick={onContinue}>
        saved-phrase
      </button>
    </div>
  )
}))

vi.mock('@/components/sync/recovery-phrase-confirm', () => ({
  RecoveryPhraseConfirm: ({
    onConfirmed,
    onBack
  }: {
    onConfirmed: () => void
    onBack: () => void
  }) => (
    <div>
      <button type="button" onClick={onConfirmed}>
        confirm-recovery
      </button>
      <button type="button" onClick={onBack}>
        back-recovery
      </button>
    </div>
  )
}))

vi.mock('@/components/sync/recovery-phrase-input', () => ({
  RecoveryPhraseInput: ({ onSubmit }: { onSubmit: (p: string) => void }) => (
    <button type="button" onClick={() => onSubmit(phrase)}>
      unlock-conflict
    </button>
  )
}))

const accountState: WizardState = {
  path: 'new',
  step: 'account',
  draft: { ...initialDraft(true), storage: 'sync' }
}

const recoveryState: WizardState = {
  path: 'new',
  step: 'recovery',
  draft: { ...initialDraft(true), storage: 'sync', paidPlan: 'pro', needsRecovery: true }
}

describe('onboarding account and recovery routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.state.status = 'unauthenticated'
    mocks.auth.state.wizardStep = 'sign-in'
    mocks.auth.state.encryptionState = 'not-required'
    mocks.auth.state.billingPlan = null
    mocks.beginEncryptionSetup.mockResolvedValue({ success: true, phrase })
    mocks.completeEncryptionSetup.mockResolvedValue({ success: true, deviceId: 'dev-1' })
    mocks.cancelEncryptionSetup.mockResolvedValue({ success: true })
    mocks.auth.linkViaRecovery.mockResolvedValue({ deviceId: 'dev-linked' })
    mocks.clipboardClearSensitive.mockResolvedValue(null)
  })

  it('advances a free sign-in on the new path directly to plan without rerouting to returning', () => {
    const dispatch = vi.fn()
    const { rerender } = render(<AccountStep state={accountState} dispatch={dispatch} />)

    mocks.auth.state.status = 'authenticated'
    mocks.auth.state.encryptionState = 'not-required'
    rerender(<AccountStep state={accountState} dispatch={dispatch} />)

    expect(dispatch).toHaveBeenCalledWith({ type: 'next' })
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'reroute-to-returning' })
  })

  it('skips plan and routes an already-paid unconfigured account directly to recovery', () => {
    const dispatch = vi.fn()
    const { rerender } = render(<AccountStep state={accountState} dispatch={dispatch} />)

    mocks.auth.state.status = 'authenticated'
    mocks.auth.state.encryptionState = 'setup-needed'
    mocks.auth.state.billingPlan = 'pro'
    rerender(<AccountStep state={accountState} dispatch={dispatch} />)

    expect(dispatch).toHaveBeenCalledWith({
      type: 'update',
      patch: { paidPlan: 'pro', needsRecovery: true }
    })
    expect(dispatch).toHaveBeenCalledWith({ type: 'goto', step: 'recovery' })
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'reroute-to-returning' })
  })

  it('reroutes a known configured device on the new path to returning vaults', () => {
    const dispatch = vi.fn()
    const { rerender } = render(<AccountStep state={accountState} dispatch={dispatch} />)

    mocks.auth.state.status = 'authenticated'
    mocks.auth.state.encryptionState = 'ready'
    rerender(<AccountStep state={accountState} dispatch={dispatch} />)

    expect(dispatch).toHaveBeenCalledWith({ type: 'reroute-to-returning' })
    expect(dispatch).toHaveBeenCalledWith({ type: 'next' })
  })

  it('completes recovery key setup in RecoveryStep and advances to ready', async () => {
    const dispatch = vi.fn()
    render(<RecoveryStep state={recoveryState} dispatch={dispatch} />)

    expect(await screen.findByTestId('recovery-display-phrase')).toHaveTextContent(phrase)
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-recovery' }))

    await waitFor(() => expect(mocks.completeEncryptionSetup).toHaveBeenCalledTimes(1))
    expect(mocks.clipboardClearSensitive).toHaveBeenCalledTimes(1)
    expect(mocks.auth.markEncryptionReady).toHaveBeenCalledWith('dev-1')
    expect(dispatch).toHaveBeenCalledWith({ type: 'next' })
  })

  it('dismisses encryption prompt and advances to ready when Not now is clicked', async () => {
    const dispatch = vi.fn()
    render(<RecoveryStep state={recoveryState} dispatch={dispatch} />)

    await screen.findByTestId('recovery-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'onboardingWizard.recovery.notNow' }))

    expect(mocks.auth.dismissEncryptionPrompt).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenCalledWith({ type: 'next' })
  })

  it('handles 409 conflict during onboarding RecoveryStep by switching to inline recovery input', async () => {
    mocks.completeEncryptionSetup.mockResolvedValueOnce({
      success: false,
      error: 'conflict',
      errorCode: 'account-setup-conflict'
    })
    const dispatch = vi.fn()
    render(<RecoveryStep state={recoveryState} dispatch={dispatch} />)

    await screen.findByTestId('recovery-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-recovery' }))

    expect(await screen.findByTestId('onboarding-recovery-conflict-notice')).toBeInTheDocument()
    expect(mocks.auth.markEncryptionUnlockNeeded).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'unlock-conflict' }))
    await waitFor(() => expect(mocks.auth.linkViaRecovery).toHaveBeenCalledWith(phrase))
    expect(mocks.auth.markEncryptionReady).toHaveBeenCalledWith('dev-linked')
    expect(dispatch).toHaveBeenCalledWith({ type: 'next' })
  })

  it('cancels the generated phrase in Rust memory when unmounted before completion', async () => {
    const dispatch = vi.fn()
    const { unmount } = render(<RecoveryStep state={recoveryState} dispatch={dispatch} />)

    await screen.findByTestId('recovery-display-phrase')
    unmount()

    expect(mocks.cancelEncryptionSetup).toHaveBeenCalledTimes(1)
  })

  it('does not cancel encryption setup on unmount after completion succeeded', async () => {
    const dispatch = vi.fn()
    const { unmount } = render(<RecoveryStep state={recoveryState} dispatch={dispatch} />)

    await screen.findByTestId('recovery-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-recovery' }))
    await waitFor(() => expect(mocks.auth.markEncryptionReady).toHaveBeenCalledWith('dev-1'))

    unmount()
    expect(mocks.cancelEncryptionSetup).not.toHaveBeenCalled()
  })

  it('reports busy state via onBusyChange while completeEncryptionSetup is in flight', async () => {
    let finishComplete: (val: { success: true; deviceId: string }) => void = () => {}
    mocks.completeEncryptionSetup.mockReturnValueOnce(
      new Promise((resolve) => {
        finishComplete = resolve
      })
    )
    const dispatch = vi.fn()
    const onBusyChange = vi.fn()
    render(<RecoveryStep state={recoveryState} dispatch={dispatch} onBusyChange={onBusyChange} />)

    await screen.findByTestId('recovery-display-phrase')
    fireEvent.click(screen.getByRole('button', { name: 'saved-phrase' }))
    fireEvent.click(screen.getByRole('button', { name: 'confirm-recovery' }))

    expect(onBusyChange).toHaveBeenCalledWith(true)

    finishComplete({ success: true, deviceId: 'dev-in-flight' })
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false))
  })
})

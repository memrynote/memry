import { act, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const authState = vi.hoisted(() => ({
  status: 'authenticated' as 'unauthenticated' | 'authenticated',
  encryptionState: 'setup-needed' as 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready',
  encryptionPromptOpen: true
}))

vi.mock('./App', () => ({
  default: () => <div data-testid="app-stub" />
}))

vi.mock('./contexts/auth-context', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({ state: authState })
}))

vi.mock('./contexts/sync-context', () => ({
  SyncProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="sync-provider-stub">{children}</div>
  )
}))

vi.mock('./components/sync/encryption-setup-modal', () => ({
  EncryptionSetupModal: () => <div data-testid="encryption-setup-modal-stub" />
}))

vi.mock('./components/writeback-failure-notice', () => ({
  WritebackFailureNotice: () => null
}))

vi.mock('./components/option-rename-unfinished-notice', () => ({
  OptionRenameUnfinishedNotice: () => null
}))

import {
  finishFirstRunWizard,
  startFirstRunWizard
} from './components/onboarding-wizard/first-run-store'
import { MainWindowRoot } from './main-window-root'

describe('MainWindowRoot', () => {
  beforeEach(() => {
    authState.status = 'authenticated'
    authState.encryptionState = 'setup-needed'
    authState.encryptionPromptOpen = true
  })

  afterEach(() => {
    act(() => finishFirstRunWizard())
  })

  it('mounts EncryptionSetupModal inside SyncProvider and suppresses it during first-run onboarding', () => {
    const { rerender } = render(<MainWindowRoot />)

    const syncProvider = screen.getByTestId('sync-provider-stub')
    const modal = screen.getByTestId('encryption-setup-modal-stub')
    expect(syncProvider).toContainElement(modal)

    act(() => startFirstRunWizard())
    rerender(<MainWindowRoot />)
    expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()

    act(() => finishFirstRunWizard())
    rerender(<MainWindowRoot />)
    expect(screen.getByTestId('encryption-setup-modal-stub')).toBeInTheDocument()

    authState.encryptionPromptOpen = false
    rerender(<MainWindowRoot />)
    expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()
  })
})

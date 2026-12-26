import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarEncryptionSetupRow } from './sidebar-encryption-setup-row'

const mocks = vi.hoisted(() => {
  const state: {
    status: string
    encryptionState: 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready'
  } = {
    status: 'authenticated',
    encryptionState: 'not-required'
  }
  return {
    auth: {
      state,
      openEncryptionPrompt: vi.fn()
    }
  }
})

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => mocks.auth
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

describe('SidebarEncryptionSetupRow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.state.status = 'authenticated'
    mocks.auth.state.encryptionState = 'not-required'
  })

  it('renders nothing when unauthenticated, not-required, or ready', () => {
    const { container, rerender } = render(<SidebarEncryptionSetupRow />)
    expect(container).toBeEmptyDOMElement()

    mocks.auth.state.encryptionState = 'ready'
    rerender(<SidebarEncryptionSetupRow />)
    expect(container).toBeEmptyDOMElement()

    mocks.auth.state.status = 'unauthenticated'
    mocks.auth.state.encryptionState = 'setup-needed'
    rerender(<SidebarEncryptionSetupRow />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders a calm row for setup-needed and reopens the encryption modal on click', () => {
    mocks.auth.state.encryptionState = 'setup-needed'
    render(<SidebarEncryptionSetupRow />)

    const button = screen.getByTestId('sidebar-encryption-setup-row')
    expect(button).toHaveAccessibleName('encryptionSetup.sidebar.setupNeeded')
    fireEvent.click(button)
    expect(mocks.auth.openEncryptionPrompt).toHaveBeenCalledTimes(1)
  })

  it('renders unlock copy for unlock-needed and reopens the modal on click', () => {
    mocks.auth.state.encryptionState = 'unlock-needed'
    render(<SidebarEncryptionSetupRow />)

    const button = screen.getByTestId('sidebar-encryption-setup-row')
    expect(button).toHaveAccessibleName('encryptionSetup.sidebar.unlockNeeded')
    fireEvent.click(button)
    expect(mocks.auth.openEncryptionPrompt).toHaveBeenCalledTimes(1)
  })
})

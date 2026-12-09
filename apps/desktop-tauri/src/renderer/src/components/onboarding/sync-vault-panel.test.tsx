import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SyncVaultPanel } from './sync-vault-panel'

const auth = vi.hoisted(() => ({ email: null as string | null }))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: { email?: string }) =>
      values?.email !== undefined ? `Signed in as ${values.email}.` : (key.split('.').at(-1) ?? key)
  })
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: { status: 'authenticated', email: auth.email } })
}))

vi.mock('@/pages/settings/setup-wizard', () => ({ SetupWizard: () => null }))

vi.mock('./use-account-vaults', () => ({
  useAccountVaults: () => ({
    load: {
      kind: 'ready',
      vaults: [
        {
          vaultUuid: 'v1',
          name: 'Work',
          itemCount: 1,
          createdAt: null,
          localPath: null,
          suggestedPath: '/Users/k/Documents/Work'
        }
      ],
      defaultParent: '/Users/k/Documents'
    },
    reload: vi.fn()
  }),
  useOpenAccountVault: () => ({
    opening: false,
    openError: null,
    setOpenError: vi.fn(),
    open: vi.fn()
  })
}))

vi.mock('./folder-field', () => ({ FolderField: () => null }))

const renderPanel = (): void => {
  render(<SyncVaultPanel onBack={vi.fn()} onOpened={vi.fn()} onCreateVault={vi.fn()} />)
}

describe('SyncVaultPanel vault chooser', () => {
  beforeEach(() => {
    auth.email = null
  })

  it('names the signed-in address', () => {
    auth.email = 'kaan@example.com'
    renderPanel()
    expect(screen.getByText('Signed in as kaan@example.com.')).toBeInTheDocument()
  })

  it('hides the signed-in line while the address is unknown', () => {
    renderPanel()
    expect(screen.getByText('chooseTitle')).toBeInTheDocument()
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument()
  })
})

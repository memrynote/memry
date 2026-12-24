import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AccountVaultInfo } from '@memry/contracts/vault-api'

import { SyncVaultPanel } from './sync-vault-panel'

const auth = vi.hoisted(() => ({ email: null as string | null }))
const account = vi.hoisted(() => ({
  vaults: [] as AccountVaultInfo[]
}))
const cloud = (vaultUuid: string, name: string): AccountVaultInfo => ({
  vaultUuid,
  name,
  itemCount: 1,
  createdAt: null,
  localPath: null,
  suggestedPath: `/Users/k/Documents/${name}`
})
const WORK = cloud('v1', 'Work')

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
      vaults: account.vaults,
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
    account.vaults = [WORK]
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

  it('tells account vaults with one name apart by their short ids, and leaves the rest alone', () => {
    // The ids share their first 8 characters, so a fixed cut would label both rows alike.
    account.vaults = [
      cloud('5f0c2a91-aaaa-4000-8000-000000000001', 'iPhone'),
      cloud('5f0c2a91-bbbb-4000-8000-000000000002', 'iPhone'),
      cloud('77d1e0f3-cccc-4000-8000-000000000003', 'Work')
    ]
    renderPanel()

    const rows = screen.getAllByRole('radio')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('5f0c2a91-a')
    expect(rows[1]).toHaveTextContent('5f0c2a91-b')
    expect(rows[2]).not.toHaveTextContent('77d1e0f3')
  })
})

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AccountVaultInfo } from '@memry/contracts/vault-api'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: { email: 'kaan@example.com' } })
}))

const { cloud } = vi.hoisted(() => ({
  cloud: (vaultUuid: string, name: string): AccountVaultInfo => ({
    vaultUuid,
    name,
    itemCount: 1,
    createdAt: null,
    localPath: null,
    suggestedPath: `/Users/k/Documents/${name}`
  })
}))

vi.mock('@/components/onboarding/use-account-vaults', () => ({
  useAccountVaults: () => ({
    load: {
      kind: 'ready',
      // The ids share their first 8 characters, so a fixed cut would label both rows alike.
      vaults: [
        cloud('5f0c2a91-aaaa-4000-8000-000000000001', 'iPhone'),
        cloud('5f0c2a91-bbbb-4000-8000-000000000002', 'iPhone'),
        cloud('77d1e0f3-cccc-4000-8000-000000000003', 'Work')
      ],
      defaultParent: '/Users/k/Documents'
    },
    reload: vi.fn()
  }),
  useOpenAccountVault: () => ({ opening: false, openError: null, open: vi.fn() })
}))

vi.mock('@/components/onboarding/folder-field', () => ({ FolderField: () => null }))

import { initialDraft } from '../wizard-model'
import { VaultStep } from './vault-step'

describe('vault step', () => {
  it('tells account vaults with one name apart by their short ids, and leaves the rest alone', () => {
    render(
      <VaultStep
        state={{ path: 'returning', step: 'vault', draft: initialDraft(true) }}
        dispatch={vi.fn()}
      />
    )

    const rows = screen.getAllByRole('radio')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('5f0c2a91-a')
    expect(rows[1]).toHaveTextContent('5f0c2a91-b')
    expect(rows[2]).not.toHaveTextContent('77d1e0f3')
  })
})

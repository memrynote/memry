import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveLocale } from '@/lib/active-locale'
import { VaultPickerStep } from './vault-picker-step'

const linking = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>)
vi.mock('@/services/linking-service', () => ({ linkingService: linking }))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, opts?: { date?: string }) =>
      key === 'setup.linking.vaultRow' ? `${key} ${opts?.date}` : key
  })
}))

const vaults = [
  { vaultUuid: 'v-a', itemCount: 367, createdAt: 1000 },
  { vaultUuid: 'v-b', itemCount: 4, createdAt: 2000 }
]

describe('VaultPickerStep', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(linking, {
      pickVaultFolder: vi.fn().mockResolvedValue({ path: '/tmp/parent' }),
      finalizeVaultChoice: vi.fn().mockResolvedValue({ success: true })
    })
  })

  afterEach(() => setActiveLocale(FALLBACK_LOCALE))

  it('formats the vault created-at date in the app language, not the OS locale', () => {
    setActiveLocale('tr')
    const createdAt = Date.UTC(2025, 5, 15, 12) / 1000
    render(
      <VaultPickerStep
        sessionId="sess-1"
        vaults={[{ vaultUuid: 'v-a', itemCount: 3, createdAt }]}
        onError={vi.fn()}
      />
    )
    expect(screen.getByText('setup.linking.vaultRow 15.06.2025')).toBeInTheDocument()
  })

  it('tells rows that carry only an id apart by their short id', () => {
    const ids = [{ vaultUuid: '0b9f3c8e-5d4a' }, { vaultUuid: '7e2d1a6c-9b3f' }]
    render(<VaultPickerStep sessionId="sess-1" vaults={ids} onError={vi.fn()} />)
    expect(screen.getByText('0b9f3c8e')).toBeInTheDocument()
    expect(screen.getByText('7e2d1a6c')).toBeInTheDocument()
    expect(screen.queryByText('setup.linking.vaultRow')).toBeNull()
  })

  it('labels two vaults whose ids share their first 8 characters apart', () => {
    const twins = [
      { vaultUuid: 'fff6328b-1111-4000', itemCount: 0, createdAt: 1000 },
      { vaultUuid: 'fff6328b-2222-4000', itemCount: 0, createdAt: 1000 },
      { vaultUuid: '0b9f3c8e-5d4a' }
    ]
    render(<VaultPickerStep sessionId="sess-1" vaults={twins} onError={vi.fn()} />)
    expect(screen.getByText('fff6328b-1')).toBeInTheDocument()
    expect(screen.getByText('fff6328b-2')).toBeInTheDocument()
    expect(screen.getByText('0b9f3c8e')).toBeInTheDocument()
  })

  it('leads each row with the vault name when the approver sent one', () => {
    const named = [
      { vaultUuid: 'fff6328b-1111-4000', name: 'Work', itemCount: 12, createdAt: 1000 },
      { vaultUuid: 'fff6328b-2222-4000', name: null, itemCount: 3, createdAt: 2000 }
    ]
    render(<VaultPickerStep sessionId="sess-1" vaults={named} onError={vi.fn()} />)
    const rows = screen.getAllByRole('listitem')
    expect(rows[0].textContent?.startsWith('Work')).toBe(true)
    expect(rows[0]).toHaveTextContent('fff6328b-1')
    // An unnamed row (an older approver, or a name that did not open) keeps its count and id.
    expect(rows[1].textContent?.startsWith('setup.linking.vaultRow')).toBe(true)
    expect(rows[1]).toHaveTextContent('fff6328b-2')
  })

  it('disables the confirm button until a folder is chosen', () => {
    render(<VaultPickerStep sessionId="sess-1" vaults={vaults} onError={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'setup.linking.vaultPickerConfirm' })).toBeDisabled()
  })

  it('finalizes with the chosen folder, the checked vaults, and the first as primary', async () => {
    render(<VaultPickerStep sessionId="sess-1" vaults={vaults} onError={vi.fn()} />)

    // v-a is checked by default; also check v-b.
    fireEvent.click(screen.getByLabelText('v-b'))

    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerChooseFolder' }))
    await screen.findByRole('button', { name: '/tmp/parent' })

    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerConfirm' }))

    await waitFor(() =>
      expect(linking.finalizeVaultChoice).toHaveBeenCalledWith({
        sessionId: 'sess-1',
        parentFolderPath: '/tmp/parent',
        selectedVaultUuids: ['v-a', 'v-b'],
        primaryVaultUuid: 'v-a'
      })
    )
  })

  it('surfaces a finalize failure via onError', async () => {
    const onError = vi.fn()
    linking.finalizeVaultChoice = vi.fn().mockResolvedValue({ success: false, error: 'boom' })
    render(<VaultPickerStep sessionId="sess-1" vaults={vaults} onError={onError} />)

    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerChooseFolder' }))
    await screen.findByRole('button', { name: '/tmp/parent' })
    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerConfirm' }))

    await waitFor(() => expect(onError).toHaveBeenCalledWith('boom'))
  })

  it('shows the finalize failure in the step itself', async () => {
    linking.finalizeVaultChoice = vi.fn().mockResolvedValue({ success: false, error: 'boom' })
    render(<VaultPickerStep sessionId="sess-1" vaults={vaults} onError={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerChooseFolder' }))
    await screen.findByRole('button', { name: '/tmp/parent' })
    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerConfirm' }))

    // The wizard renders `wizardError` only on the sign-in/OTP/recovery steps,
    // so without this the failure is invisible and the button looks dead.
    expect(await screen.findByRole('alert')).toHaveTextContent('boom')
  })

  it('surfaces folder picker failures in the step and via onError', async () => {
    const onError = vi.fn()
    linking.pickVaultFolder = vi.fn().mockRejectedValue(new Error('dialog unavailable'))
    render(<VaultPickerStep sessionId="sess-1" vaults={vaults} onError={onError} />)

    fireEvent.click(screen.getByRole('button', { name: 'setup.linking.vaultPickerChooseFolder' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('dialog unavailable')
    expect(onError).toHaveBeenCalledWith('dialog unavailable')
  })
})

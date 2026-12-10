import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import React from 'react'
import type * as UseVaultModule from '@/hooks/use-vault'

const mocks = vi.hoisted(() => ({
  status: { path: '/vaults/Active' } as { path: string } | null,
  accountVaults: [
    { vaultUuid: 'uuid-cloud', name: 'Cloud', itemCount: 12, localPath: null, createdAt: null }
  ],
  switchVault: vi.fn(),
  selectVault: vi.fn(),
  createVault: vi.fn(),
  openSettings: vi.fn(),
  refresh: vi.fn()
}))

vi.mock('@/components/ui/picker', async () => {
  const PickerContext = React.createContext<(value: string) => void>(() => {})
  const OpenChangeContext = React.createContext<(open: boolean) => void>(() => {})
  function Picker({
    children,
    onValueChange,
    onOpenChange
  }: {
    children: ReactNode
    onValueChange: (value: string) => void
    onOpenChange: (open: boolean) => void
  }) {
    return (
      <OpenChangeContext.Provider value={onOpenChange}>
        <PickerContext.Provider value={onValueChange}>{children}</PickerContext.Provider>
      </OpenChangeContext.Provider>
    )
  }
  Picker.Trigger = ({ children }: { children: ReactNode }) => {
    const onOpenChange = React.useContext(OpenChangeContext)
    return (
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- pointer-only wrapper; keyboard access is provided by the inner controls
      <div data-testid="picker-trigger" onClick={() => onOpenChange(true)}>
        {children}
      </div>
    )
  }
  Picker.Content = ({ children }: { children: ReactNode }) => <div>{children}</div>
  Picker.List = ({ children }: { children: ReactNode }) => <div>{children}</div>
  Picker.Separator = () => <hr />
  Picker.Empty = ({ message }: { message: string }) => <div>{message}</div>
  Picker.Item = ({ value, label }: { value: string; label: string }) => {
    const onValueChange = React.useContext(PickerContext)
    return (
      <button type="button" onClick={() => onValueChange(value)}>
        {label}
      </button>
    )
  }
  return { Picker }
})

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, vars?: Record<string, string>) => (vars?.name ? `${key}:${vars.name}` : key)
  })
}))
vi.mock('@/hooks/use-vault', async (importOriginal) => ({
  ...(await importOriginal<typeof UseVaultModule>()),
  useVault: () => ({
    status: mocks.status,
    isLoading: false,
    selectVault: mocks.selectVault,
    switchVault: mocks.switchVault,
    createVault: mocks.createVault
  })
}))
vi.mock('@/hooks/use-account-vaults', () => ({
  useAccountVaults: () => ({ accountVaults: mocks.accountVaults, refresh: mocks.refresh })
}))
vi.mock('@/contexts/settings-modal-context', () => ({
  useSettingsModal: () => ({ open: mocks.openSettings })
}))
vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: { status: 'authenticated', email: 'k@example.com' } })
}))
vi.mock('@/components/ui/sidebar', () => ({
  SidebarMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarMenuItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarMenuButton: ({ children }: { children: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  useSidebar: () => ({ isMobile: false, open: true, setOpen: vi.fn(), setOpenMobile: vi.fn() })
}))
vi.mock('@/components/download-vault-dialog', () => ({
  DownloadVaultDialog: () => null
}))

import { VaultSwitcher } from './vault-switcher'
import { vaultService } from '@/services/vault-service'
import { beginVaultSwitch, endVaultSwitch, resetVaultSwitchState } from '@/lib/vault-switch-state'
import type { SandboxInfo, VaultInfo } from '../../../preload/index.d'

const vault = (name: string, extra: Partial<VaultInfo> = {}): VaultInfo => ({
  path: `/vaults/${name}`,
  name,
  noteCount: 0,
  taskCount: 0,
  lastOpened: '2026-09-01T00:00:00.000Z',
  isDefault: false,
  ...extra
})

const deleteFromAccount = vi.spyOn(vaultService, 'deleteFromAccount')

const ACTIVE = vault('Active', { vaultUuid: 'uuid-active' })
const OLD = vault('Old', { vaultUuid: 'uuid-old' })

const OTHER_SANDBOX: SandboxInfo = { path: '/userData/Sandbox', exists: true }

function serveVaults(...lists: VaultInfo[][]): void {
  const getAll = vi.mocked(window.api.vault.getAll)
  getAll.mockReset()
  for (const vaults of lists.slice(0, -1)) {
    getAll.mockResolvedValueOnce({ vaults, currentVault: ACTIVE.path, sandbox: OTHER_SANDBOX })
  }
  getAll.mockResolvedValue({
    vaults: lists[lists.length - 1],
    currentVault: ACTIVE.path,
    sandbox: OTHER_SANDBOX
  })
}

describe('VaultSwitcher delete from account', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    deleteFromAccount.mockResolvedValue(undefined)
    serveVaults([ACTIVE, OLD])
  })

  it('offers delete on a local non-active vault', async () => {
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByLabelText('Delete Old from account'))
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.deleteVaultConfirm'))
    await waitFor(() => expect(deleteFromAccount).toHaveBeenCalledWith('uuid-old'))
  })

  it('drops a local vault from the list once it is deleted from the account', async () => {
    serveVaults([ACTIVE, OLD], [ACTIVE])
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByLabelText('Delete Old from account'))
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.deleteVaultConfirm'))

    await waitFor(() => expect(screen.queryByText('Old')).not.toBeInTheDocument())
    expect(document.querySelector('[data-active-vault="true"]')).toHaveTextContent('Active')
  })

  it('reloads the list on open, so a vault removed elsewhere is gone', async () => {
    serveVaults([ACTIVE, OLD], [ACTIVE])
    render(<VaultSwitcher />)
    expect(await screen.findByText('Old')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('picker-trigger'))

    await waitFor(() => expect(screen.queryByText('Old')).not.toBeInTheDocument())
  })

  it('offers delete on a cloud-only vault', async () => {
    render(<VaultSwitcher />)
    fireEvent.click(screen.getByLabelText('Delete Cloud from account'))
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.deleteVaultConfirm'))
    await waitFor(() => expect(deleteFromAccount).toHaveBeenCalledWith('uuid-cloud'))
  })

  it('never offers delete on the active vault', async () => {
    render(<VaultSwitcher />)
    await screen.findByLabelText('Delete Old from account')
    expect(screen.queryByLabelText('Delete Active from account')).not.toBeInTheDocument()
  })

  it('keeps remove-from-list separate from delete', async () => {
    serveVaults([ACTIVE, OLD], [ACTIVE])
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByLabelText('Remove Old from list'))
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.remove2'))
    await waitFor(() => expect(screen.queryByText('Old')).not.toBeInTheDocument())
    expect(window.api.vault.remove).toHaveBeenCalledWith('/vaults/Old')
    expect(deleteFromAccount).not.toHaveBeenCalled()
  })

  it('shows an inactive vault row actions while one of them has keyboard focus', async () => {
    render(<VaultSwitcher />)
    const actions = (await screen.findByLabelText('Remove Old from list')).parentElement

    expect(actions).toContainElement(screen.getByLabelText('Delete Old from account'))
    expect(actions).toHaveClass('opacity-0', 'group-hover/vault:opacity-100')
    expect(actions).toHaveClass('focus-within:opacity-100')
  })

  it('does not delete when the confirm is cancelled', async () => {
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByLabelText('Delete Old from account'))
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.cancel'))
    expect(deleteFromAccount).not.toHaveBeenCalled()
  })
})

describe('VaultSwitcher account vaults with one name', () => {
  const cloud = (vaultUuid: string, name: string) => ({
    vaultUuid,
    name,
    itemCount: 2,
    localPath: null,
    createdAt: null
  })
  const saved = [...mocks.accountVaults]

  beforeEach(() => {
    vi.clearAllMocks()
    serveVaults([ACTIVE])
  })

  afterEach(() => {
    mocks.accountVaults.splice(0, mocks.accountVaults.length, ...saved)
  })

  it('tells two cloud vaults with one name apart by their short ids, and leaves the rest alone', async () => {
    // The ids share their first 8 characters, so a fixed cut would label both rows alike (#7418).
    mocks.accountVaults.splice(
      0,
      mocks.accountVaults.length,
      cloud('5f0c2a91-aaaa-4000-8000-000000000001', 'iPhone'),
      cloud('5f0c2a91-bbbb-4000-8000-000000000002', 'iPhone'),
      cloud('77d1e0f3-cccc-4000-8000-000000000003', 'Work')
    )
    render(<VaultSwitcher />)

    const rows = (await screen.findAllByText('iPhone')).map((name) => name.closest('button')!)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('5f0c2a91-a')
    expect(rows[1]).toHaveTextContent('5f0c2a91-b')
    expect(screen.getByText('Work').closest('button')).not.toHaveTextContent('77d1e0f3')
  })
})

describe('VaultSwitcher missing vault folder', () => {
  const GONE = vault('Gone', { isMissing: true })

  beforeEach(() => {
    vi.clearAllMocks()
    deleteFromAccount.mockResolvedValue(undefined)
    serveVaults([ACTIVE, OLD, GONE])
  })

  it('marks a vault whose folder is missing and does not switch to it', async () => {
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByText('Gone'))

    expect(screen.getAllByText('phaseF.componentsVaultSwitcher.missing')).toHaveLength(1)
    expect(mocks.switchVault).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Old'))
    expect(mocks.switchVault).toHaveBeenCalledWith(
      '/vaults/Old',
      expect.objectContaining({ name: 'Old' })
    )
  })

  it('keeps a missing vault until the user forgets it', async () => {
    serveVaults([ACTIVE, OLD, GONE], [ACTIVE, OLD])
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByLabelText('Remove Gone from list'))
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.remove2'))

    await waitFor(() => expect(screen.queryByText('Gone')).not.toBeInTheDocument())
    expect(window.api.vault.remove).toHaveBeenCalledWith('/vaults/Gone')
  })

  it('forgets a missing vault from the keyboard', async () => {
    serveVaults([ACTIVE, OLD, GONE], [ACTIVE, OLD])
    render(<VaultSwitcher />)
    fireEvent.keyDown(await screen.findByLabelText('Remove Gone from list'), { key: 'Enter' })
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.remove2'))

    await waitFor(() => expect(screen.queryByText('Gone')).not.toBeInTheDocument())
    expect(mocks.switchVault).not.toHaveBeenCalled()
  })

  it('deletes a local vault from the account from the keyboard', async () => {
    render(<VaultSwitcher />)
    fireEvent.keyDown(await screen.findByLabelText('Delete Old from account'), { key: 'Enter' })
    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.deleteVaultConfirm'))

    await waitFor(() => expect(deleteFromAccount).toHaveBeenCalledWith('uuid-old'))
    expect(mocks.switchVault).not.toHaveBeenCalled()
  })
})

describe('VaultSwitcher during a vault switch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetVaultSwitchState()
    serveVaults([ACTIVE, OLD])
  })

  it('does not start a second switch while one is pending', async () => {
    render(<VaultSwitcher />)
    const old = await screen.findByText('Old')

    beginVaultSwitch({ path: '/vaults/Other', name: 'Other' }, null)
    fireEvent.click(old)
    expect(mocks.switchVault).not.toHaveBeenCalled()

    endVaultSwitch(true)
    fireEvent.click(old)
    expect(mocks.switchVault).toHaveBeenCalledTimes(1)
  })
})

describe('VaultSwitcher new vault entries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetVaultSwitchState()
    serveVaults([ACTIVE, OLD])
    mocks.createVault.mockResolvedValue({ success: true, vault: null })
  })

  it('opens a folder as a vault through the folder picker', async () => {
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByText('phaseF.componentsVaultSwitcher.openFolderAsVault'))
    expect(mocks.selectVault).toHaveBeenCalledWith(undefined)
  })

  it('creates a vault with the onboarding create form, and cancels without creating', async () => {
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByText('phaseF.componentsVaultSwitcher.createVault'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText('phaseF.componentsVaultOnboarding.flow.back')).toBeNull()

    fireEvent.click(within(dialog).getByText('phaseF.componentsVaultOnboarding.flow.cancel'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(mocks.createVault).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('phaseF.componentsVaultSwitcher.createVault'))
    const reopened = await screen.findByRole('dialog')
    fireEvent.change(within(reopened).getByRole('textbox'), { target: { value: 'Work' } })
    await within(reopened).findByText('/mock/Documents/Memry/Work')
    fireEvent.click(
      within(reopened).getByRole('button', {
        name: 'phaseF.componentsVaultOnboarding.flow.createVault'
      })
    )

    await waitFor(() =>
      expect(mocks.createVault).toHaveBeenCalledWith('/mock/Documents/Memry', 'Work')
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('VaultSwitcher sandbox vault', () => {
  const SANDBOX_PATH = '/userData/Sandbox'

  function serveSandbox(exists: boolean): void {
    vi.mocked(window.api.vault.getAll).mockReset()
    vi.mocked(window.api.vault.getAll).mockResolvedValue({
      vaults: [ACTIVE, OLD],
      currentVault: ACTIVE.path,
      sandbox: { path: SANDBOX_PATH, exists }
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.status = { path: ACTIVE.path }
    mocks.switchVault.mockResolvedValue({ success: true, vault: null })
  })

  it('sits between the vault sections and Create vault, each behind a divider', async () => {
    serveSandbox(true)
    const { container } = render(<VaultSwitcher />)
    const sandbox = await screen.findByText('phaseF.componentsVaultSwitcher.sandboxVault')

    const order = Array.from(container.querySelectorAll('button, hr')).map((node) =>
      node.tagName === 'HR' ? 'divider' : (node.textContent ?? '')
    )
    const at = order.findIndex((entry) => entry.includes(sandbox.textContent ?? ''))
    expect(order[at - 1]).toBe('divider')
    expect(order[at + 1]).toBe('divider')
    expect(order[at + 2]).toBe('phaseF.componentsVaultSwitcher.createVault')
  })

  it('invites the first try, then generates and switches into it', async () => {
    serveSandbox(false)
    render(<VaultSwitcher />)
    fireEvent.click(await screen.findByText('phaseF.componentsVaultSwitcher.trySandbox'))

    await waitFor(() =>
      expect(mocks.switchVault).toHaveBeenCalledWith(
        SANDBOX_PATH,
        expect.objectContaining({ icon: 'icon:CodesandboxIcon' })
      )
    )
    expect(window.api.vault.prepareSandbox).toHaveBeenCalledWith(false)
  })

  it('resets without switching, and never offers remove or delete', async () => {
    serveSandbox(true)
    render(<VaultSwitcher />)
    await screen.findByText('phaseF.componentsVaultSwitcher.sandboxVault')
    expect(screen.queryByLabelText(/Remove Sandbox|Delete Sandbox/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('phaseF.componentsVaultSwitcher.resetSandbox'))

    await waitFor(() => expect(window.api.vault.prepareSandbox).toHaveBeenCalledWith(true))
    expect(mocks.switchVault).not.toHaveBeenCalled()
  })

  it('marks the sandbox active, with no reset while inside it', async () => {
    serveSandbox(true)
    mocks.status = { path: SANDBOX_PATH }
    render(<VaultSwitcher />)
    await screen.findByText('phaseF.componentsVaultSwitcher.sandboxVault')

    expect(document.querySelector('[data-sandbox-vault]')).toHaveAttribute(
      'data-active-vault',
      'true'
    )
    expect(
      screen.queryByLabelText('phaseF.componentsVaultSwitcher.resetSandbox')
    ).not.toBeInTheDocument()
  })
})

describe('VaultSwitcher current vault label', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    serveVaults([ACTIVE])
  })

  it('shows the folder name of a Windows vault path', () => {
    mocks.status = { path: 'C:\\Users\\a\\Vault' }
    render(<VaultSwitcher renderTrigger={({ name }) => <span data-testid="name">{name}</span>} />)
    expect(screen.getByTestId('name')).toHaveTextContent(/^Vault$/)
  })
})

import { useReducer } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { SyncVaultPanel } from '@/components/onboarding/sync-vault-panel'
import { SettingsView } from '@/components/settings-view'
import { SettingsModalProvider, useSettingsModal } from '@/contexts/settings-modal-context'
import { authReducer, initialState, type WizardStep } from '@/contexts/auth-reducer'
import { commands } from '../../../../generated/bindings'
import { SetupWizard } from './setup-wizard'

vi.mock('../../../../generated/bindings', () => ({
  commands: { syncPickVaultFolder: vi.fn(), syncFinalizeVaultChoice: vi.fn() }
}))
vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))
vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/ui/sidebar', () => ({ useSidebar: () => ({ open: true }) }))
vi.mock('@/contexts/tabs', () => ({ useActiveTab: () => null }))
vi.mock('@/pages/settings', () => ({ SettingsContent: () => <SetupWizard /> }))
vi.mock('@/contexts/auth-context', () => ({
  useAuth() {
    const [state, dispatch] = useReducer(authReducer, {
      ...initialState,
      status: 'authenticating',
      wizardStep: 'linking-vault-picker',
      wizardLinkingSessionId: 'approved',
      wizardVaults: [{ vaultUuid: 'home' }]
    })
    return {
      state,
      setWizardStep: (step: WizardStep) => dispatch({ type: 'WIZARD_SET_STEP', step }),
      setWizardError: (error: string) => dispatch({ type: 'WIZARD_SET_ERROR', error })
    }
  }
}))

function Workspace() {
  const settings = useSettingsModal()
  if (!settings.isOpen) return <button onClick={() => settings.open()}>Settings</button>
  return (
    <>
      <button onClick={() => settings.setActiveSection('vault')}>Vault settings</button>
      {settings.activeSection === 'account' && <SettingsView />}
    </>
  )
}

async function submit() {
  const user = userEvent.setup()
  vi.mocked(commands.syncPickVaultFolder).mockResolvedValue('/chosen')
  render(
    <SettingsModalProvider>
      <Workspace />
    </SettingsModalProvider>
  )
  await user.click(screen.getByText('Settings'))
  await user.click(screen.getByText('setup.linking.vaultPickerChooseFolder'))
  await user.click(screen.getByText('setup.linking.vaultPickerConfirm'))
  return user
}

it('keeps Settings on the picker through native finalization and releases it on folder failure', async () => {
  const native = Promise.withResolvers<null>()
  vi.mocked(commands.syncFinalizeVaultChoice).mockReturnValue(native.promise)
  const user = await submit()
  await user.keyboard('{Escape}')
  expect(screen.getByText('setup.linking.finishing')).toBeVisible()
  await user.click(screen.getByText('Vault settings'))
  expect(screen.getByText('setup.linking.finishing')).toBeVisible()
  await act(async () =>
    native.reject({
      kind: 'storage',
      code: 'linking_vault_choice_failed',
      message: 'Folder unavailable'
    })
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Folder unavailable')
  expect(screen.getByText('/chosen')).toBeVisible()
  await user.keyboard('{Escape}')
  expect(screen.getByText('Settings')).toBeVisible()
})

it('locks Back on the returning user panel until vault finalization fails', async () => {
  const native = Promise.withResolvers<null>()
  vi.mocked(commands.syncFinalizeVaultChoice).mockReturnValue(native.promise)
  vi.mocked(commands.syncPickVaultFolder).mockResolvedValue('/chosen')
  const user = userEvent.setup()
  const back = vi.fn()
  render(<SyncVaultPanel onBack={back} onOpened={vi.fn()} onCreateVault={vi.fn()} />)
  const label = 'phaseF.componentsVaultOnboarding.flow.back'
  expect(screen.getByText(label)).toBeVisible()
  await user.click(screen.getByText('setup.linking.vaultPickerChooseFolder'))
  await user.click(screen.getByText('setup.linking.vaultPickerConfirm'))
  expect(screen.getByText('setup.linking.finishing')).toBeVisible()
  expect(screen.queryByText(label)).not.toBeInTheDocument()
  await act(async () => native.reject(new Error('Folder unavailable')))
  await user.click(screen.getByText(label))
  expect(back).toHaveBeenCalledOnce()
})

it.each(['linking_no_session', 'linking_session_expired'])(
  'offers a new scan after %s',
  async (code) => {
    vi.mocked(commands.syncFinalizeVaultChoice).mockRejectedValue({
      kind: 'auth',
      code,
      message: 'Expired'
    })
    const user = await submit()
    expect(await screen.findByRole('alert')).toBeVisible()
    await user.click(screen.getByText('setup.linking.qrChoice'))
    expect(screen.getByText('setup.linking.codeTitle')).toBeVisible()
  }
)

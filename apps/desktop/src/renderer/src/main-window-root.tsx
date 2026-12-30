import App from './App'
import { AuthProvider, useAuth } from './contexts/auth-context'
import { SyncProvider } from './contexts/sync-context'
import { AccountResetNotice } from './components/sync/account-reset-notice'
import { EncryptionSetupModal } from './components/sync/encryption-setup-modal'
import { useFirstRunWizardActive } from './components/onboarding-wizard/first-run-store'
import { WritebackFailureNotice } from './components/writeback-failure-notice'
import { OptionRenameUnfinishedNotice } from './components/option-rename-unfinished-notice'

function EncryptionSetupGate(): React.JSX.Element | null {
  const { state: authState } = useAuth()
  const firstRunActive = useFirstRunWizardActive()
  if (authState.status !== 'authenticated' || firstRunActive) return null
  if (authState.encryptionPromptOpen) return <EncryptionSetupModal />
  return authState.encryptionState === 'ready' ? (
    <AccountResetNotice key={authState.deviceId} />
  ) : null
}

/**
 * The main window's tree below the providers every window shares (main.tsx).
 * Loaded by main.tsx only when the window is not quick capture, so the quick
 * capture window never evaluates App or the auth and sync providers.
 */
export function MainWindowRoot(): React.JSX.Element {
  return (
    <AuthProvider>
      <SyncProvider>
        <App />
        <EncryptionSetupGate />
        {/* After <App />, so the Toaster it renders is already mounted. */}
        <WritebackFailureNotice />
        <OptionRenameUnfinishedNotice />
      </SyncProvider>
    </AuthProvider>
  )
}

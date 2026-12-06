import {
  createContext,
  useContext,
  useReducer,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { toast } from 'sonner'
import { useAuth } from './auth-context'
import { onVaultStatusChanged } from '@/services/vault-service'
import {
  onDeviceRevoked,
  onLinkingApproved,
  onLinkingRequest,
  onSessionExpired,
  onVaultBindingChanged,
  onVaultRecoveryNeeded,
  syncAccountService
} from '@/services/sync-account-service'
import {
  onAttachmentUploadFailed,
  onDownloadProgress,
  onUploadProgress
} from '@/services/attachment-events'
import {
  onCertificatePinFailed,
  onClockSkewWarning,
  onInitialSyncProgress,
  onQueueCleared,
  onSecurityWarning,
  onSyncStatusChanged,
  onSyncedRecords,
  syncService
} from '@/services/sync-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { requestOpenSettings } from '@/lib/settings-navigation'
import { DeviceRevokedDialog } from '@/components/sync/device-revoked-dialog'
import { VaultRecoveryDialog } from '@/components/sync/vault-recovery-dialog'
import { VaultBindingDialog } from '@/components/sync/vault-binding-dialog'
import { SessionExpiredDialog } from '@/components/sync/session-expired-dialog'
import {
  isSessionEndedReason,
  type InitialSyncPhase,
  type LinkingRequestEvent,
  type VaultRecoveryNeededEvent
} from '@memry/contracts/ipc-events'
import type {
  SyncControlSurface,
  SyncErrorCategory,
  VaultBindingChoice,
  VaultBindingState
} from '@memry/contracts/ipc-sync-ops'
import { useT } from '@memry/i18n/renderer'
import type { SyncStatus } from '@/sync/collaboration-status'
import { announceSyncNowResult } from '@/sync/sync-now-feedback'

const log = createLogger('SyncContext')

interface ProgressEntry {
  progress: number
  status: string
  /** Set once the transfer ends; the prune sweep drops it after the retention window. */
  completedAt?: number
}

/**
 * Terminal statuses main sends when a transfer is over. They are the only
 * end-of-transfer signal for a transfer that dies below 100% — a failed or
 * abandoned one — so they must mark the entry finishable exactly like a full
 * bar does, or its file-block overlay stays pinned for the life of the window.
 * An age heuristic cannot stand in for them: 'waiting_network' is legitimately
 * silent for long stretches and is still live.
 */
const TERMINAL_TRANSFER_STATUSES = new Set(['completed', 'failed'])

/**
 * How long a finished transfer's entry survives so the progress UI can settle.
 * A full bar also counts as finished: main reaches 100% before the last
 * server round-trip, so the terminal event can still be several seconds out.
 */
export const SYNC_PROGRESS_RETENTION_MS = 5_000
const PRUNE_INTERVAL_MS = 5_000

interface SyncActivity {
  pushCount: number
  pullCount: number
}

interface SyncState {
  status: SyncStatus
  lastSyncAt: number | null
  pendingCount: number
  error: string | null
  errorCategory: SyncErrorCategory | null
  offlineSince: number | null
  uploadProgress: Record<string, ProgressEntry> | null
  downloadProgress: Record<string, ProgressEntry> | null
  sessionExpired: boolean
  deviceRevoked: { unsyncedCount: number } | null
  clockSkewDetected: boolean
  initialSyncProgress: { phase: InitialSyncPhase; current: number; total: number } | null
  syncActivity: SyncActivity
}

type SyncAction =
  | {
      type: 'STATUS_CHANGED'
      status: SyncStatus
      lastSyncAt?: number
      pendingCount: number
      error?: string
      errorCategory?: SyncErrorCategory
      offlineSince?: number
    }
  | { type: 'SET_ERROR'; error: string }
  | { type: 'CLEAR_ERROR' }
  // `key` is the transfer's vault-relative file when main names it, else its attachment id.
  | { type: 'UPLOAD_PROGRESS'; key: string; progress: number; status: string }
  | { type: 'DOWNLOAD_PROGRESS'; key: string; progress: number; status: string }
  | { type: 'SESSION_EXPIRED'; error: string }
  | { type: 'DEVICE_REVOKED'; unsyncedCount: number; error: string }
  | { type: 'PRUNE_STALE'; now: number }
  | { type: 'QUEUE_CLEARED' }
  | { type: 'CLOCK_SKEW_WARNING' }
  | { type: 'RECORDS_PULLED'; lastSyncAt: number; count: number }
  | { type: 'INITIAL_SYNC_PROGRESS'; phase: InitialSyncPhase; current: number; total: number }
  | { type: 'RESET' }

export const initialState: SyncState = {
  status: 'unknown',
  lastSyncAt: null,
  pendingCount: 0,
  error: null,
  errorCategory: null,
  offlineSince: null,
  uploadProgress: null,
  downloadProgress: null,
  sessionExpired: false,
  deviceRevoked: null,
  clockSkewDetected: false,
  initialSyncProgress: null,
  syncActivity: { pushCount: 0, pullCount: 0 }
}

function recordProgress(
  current: Record<string, ProgressEntry> | null,
  key: string,
  progress: number,
  status: string
): Record<string, ProgressEntry> {
  const finished = progress >= 100 || TERMINAL_TRANSFER_STATUSES.has(status)
  const entry: ProgressEntry = finished
    ? { progress, status, completedAt: Date.now() }
    : { progress, status }
  return { ...current, [key]: entry }
}

/** Returns the same reference when nothing expired, so the reducer can bail out. */
function pruneProgress(
  current: Record<string, ProgressEntry> | null,
  now: number
): Record<string, ProgressEntry> | null {
  if (!current) return current
  const kept = Object.entries(current).filter(
    ([, entry]) =>
      entry.completedAt === undefined || now - entry.completedAt < SYNC_PROGRESS_RETENTION_MS
  )
  if (kept.length === Object.keys(current).length) return current
  return kept.length > 0 ? Object.fromEntries(kept) : null
}

export function syncReducer(state: SyncState, action: SyncAction): SyncState {
  switch (action.type) {
    case 'STATUS_CHANGED': {
      // Main sends a page's count up to 150 ms after the status leaves `syncing`, so a reset on
      // leaving would let the last page's count carry into the next cycle. A cycle's counts
      // start at zero when it starts.
      const startingSync = state.status !== 'syncing' && action.status === 'syncing'
      // A pull that dies in a rethrowing failure category (offline, rate-limit,
      // auth) never reaches phase:'complete', so the last INITIAL_SYNC_PROGRESS
      // event would outlive its transfer and keep the skeleton and the
      // pending-body hint pinned over a dead one. These statuses are
      // terminal-for-now, so they retire the progress. 'idle' is deliberately
      // NOT included: releaseLock emits a transient idle blip between the
      // pull→push phases mid-fullSync, and clearing on it would flicker the
      // progress UI on every healthy cycle.
      const transferEnded =
        action.status === 'error' || action.status === 'offline' || action.status === 'paused'
      return {
        ...state,
        status: action.status,
        lastSyncAt: action.lastSyncAt ?? state.lastSyncAt,
        pendingCount: action.pendingCount,
        error: action.error ?? null,
        errorCategory: action.errorCategory ?? null,
        offlineSince: action.offlineSince ?? null,
        initialSyncProgress: transferEnded ? null : state.initialSyncProgress,
        syncActivity: startingSync ? { pushCount: 0, pullCount: 0 } : state.syncActivity
      }
    }
    case 'SET_ERROR':
      return { ...state, status: 'error', error: action.error }
    case 'CLEAR_ERROR':
      return {
        ...state,
        error: null,
        errorCategory: null,
        status: state.status === 'error' ? 'idle' : state.status
      }
    case 'UPLOAD_PROGRESS':
      return {
        ...state,
        uploadProgress: recordProgress(
          state.uploadProgress,
          action.key,
          action.progress,
          action.status
        )
      }
    case 'DOWNLOAD_PROGRESS':
      return {
        ...state,
        downloadProgress: recordProgress(
          state.downloadProgress,
          action.key,
          action.progress,
          action.status
        )
      }
    case 'SESSION_EXPIRED':
      return { ...state, sessionExpired: true, status: 'error', error: action.error }
    case 'DEVICE_REVOKED':
      return {
        ...state,
        deviceRevoked: { unsyncedCount: action.unsyncedCount },
        status: 'error',
        error: action.error
      }
    case 'PRUNE_STALE': {
      const uploadProgress = pruneProgress(state.uploadProgress, action.now)
      const downloadProgress = pruneProgress(state.downloadProgress, action.now)
      if (uploadProgress === state.uploadProgress && downloadProgress === state.downloadProgress) {
        return state
      }
      return { ...state, uploadProgress, downloadProgress }
    }
    case 'QUEUE_CLEARED':
      return { ...state, pendingCount: 0 }
    case 'CLOCK_SKEW_WARNING':
      return { ...state, clockSkewDetected: true }
    case 'RECORDS_PULLED':
      return {
        ...state,
        // Main sets the first lastSyncAt when a pull completes. Records applied
        // mid-pull must not stand in for it.
        lastSyncAt: state.lastSyncAt === null ? null : action.lastSyncAt,
        syncActivity: {
          ...state.syncActivity,
          pullCount: state.syncActivity.pullCount + action.count
        }
      }
    case 'INITIAL_SYNC_PROGRESS':
      if (action.phase === 'complete') return { ...state, initialSyncProgress: null }
      return {
        ...state,
        initialSyncProgress: {
          phase: action.phase,
          current: action.current,
          total: action.total
        }
      }
    case 'RESET':
      return initialState
    default:
      return state
  }
}

interface SyncContextValue {
  state: SyncState
  triggerSync: () => Promise<void>
  pause: (surface: SyncControlSurface) => Promise<void>
  resume: (surface: SyncControlSurface) => Promise<void>
  clearError: () => void
  linkingRequest: LinkingRequestEvent | null
  clearLinkingRequest: () => void
  dismissDeviceRevoked: () => void
  vaultRecovery: VaultRecoveryNeededEvent | null
  clearVaultRecovery: () => void
  /** Whether the open vault syncs with this account; see `VaultBindingState`. */
  vaultBinding: VaultBindingState
  resolveVaultBinding: (choice: VaultBindingChoice) => Promise<void>
  /** Reopen the binding prompt after it was dismissed. */
  openVaultBindingPrompt: () => void
}

const SyncContext = createContext<SyncContextValue | null>(null)

const NEUTRAL_BINDING: VaultBindingState = { status: 'bound' }

export function useSync(): SyncContextValue {
  const context = useContext(SyncContext)
  if (!context) {
    throw new Error('useSync must be used within a SyncProvider')
  }
  return context
}

/**
 * Tolerant variant for components that merely ENHANCE their rendering with
 * sync state (initial-sync skeletons, pending-body hints) and must not couple
 * their mountability to the provider — canvas embeds and unit tests render
 * them without one. `null` means "no sync information", which every caller
 * treats exactly like "no sync in progress".
 */
export function useSyncOptional(): SyncContextValue | null {
  return useContext(SyncContext)
}

interface SyncProviderProps {
  children: ReactNode
}

export function SyncProvider({ children }: SyncProviderProps): React.JSX.Element {
  const { state: authState, logout } = useAuth()
  const { t } = useT('errors')
  const { t: tSettings } = useT('settings')
  const [state, dispatch] = useReducer(syncReducer, initialState)
  const [linkingRequest, setLinkingRequest] = useState<LinkingRequestEvent | null>(null)
  const [vaultRecovery, setVaultRecovery] = useState<VaultRecoveryNeededEvent | null>(null)
  const [reauthRequired, setReauthRequired] = useState(false)
  const [vaultBinding, setVaultBinding] = useState<VaultBindingState>(NEUTRAL_BINDING)
  const [bindingPromptDismissed, setBindingPromptDismissed] = useState(false)

  useEffect(() => {
    if (authState.status !== 'authenticated') {
      dispatch({ type: 'RESET' })
      // oxlint-disable-next-line react/set-state-in-effect -- sign-out must drop the vault binding in the same pass as the reducer reset
      setVaultBinding(NEUTRAL_BINDING)
      return undefined
    }

    let cancelled = false

    const init = async (): Promise<void> => {
      try {
        const status = await syncService.getStatus()
        if (cancelled) return
        const error = status.error ? extractErrorMessage(status.error, '') : undefined
        dispatch({
          type: 'STATUS_CHANGED',
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- IPC status is a plain string from main; SyncStatus is the closed set main emits
          status: status.status as SyncStatus,
          lastSyncAt: status.lastSyncAt,
          pendingCount: status.pendingCount,
          error,
          errorCategory: status.errorCategory,
          offlineSince: status.offlineSince
        })
      } catch {
        if (!cancelled) {
          dispatch({ type: 'SET_ERROR', error: t('sync.statusFetchFailed') })
        }
      }
    }
    void init()

    // Main decides at runtime start, which can be before this window listens,
    // so read the current answer as well as subscribing to changes. A decision
    // sent before the listener went live reaches nobody, so the answer is read
    // again once it is live (#4270). A read issued before an event is older
    // than that event and is dropped.
    const applyBinding = (next: VaultBindingState): void => {
      if (cancelled) return
      setVaultBinding(next)
      setBindingPromptDismissed(false)
    }
    let bindingEvents = 0
    const readBinding = (): void => {
      const issuedAfter = bindingEvents
      void syncAccountService
        .getVaultBinding()
        .then((binding) => {
          if (issuedAfter === bindingEvents) applyBinding(binding)
        })
        .catch((error: unknown) => log.warn('vault binding read failed', error))
    }
    readBinding()

    const cleanups: Array<() => void> = []
    cleanups.push(
      onVaultBindingChanged((binding) => {
        bindingEvents += 1
        applyBinding(binding)
      }, readBinding)
    )

    // These toasts vanish in ten seconds; the same failures are kept in the
    // vault activity log, so the toast offers the way back to them.
    const activityAction = (): { label: string; onClick: () => void } => ({
      label: tSettings('vault.activity.toastAction'),
      onClick: () => requestOpenSettings('vault:activity')
    })

    cleanups.push(
      onSyncStatusChanged(
        (event) => {
          if (cancelled) return
          const error = event.error ? extractErrorMessage(event.error, '') : undefined
          dispatch({
            type: 'STATUS_CHANGED',
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- IPC status event type is unresolved here; main emits the SyncStatus set
            status: event.status as SyncStatus,
            lastSyncAt: event.lastSyncAt,
            pendingCount: event.pendingCount,
            error,
            errorCategory: event.errorCategory,
            offlineSince: event.offlineSince
          })
          if (event.errorCategory === 'storage_quota_exceeded') {
            toast.error(t('sync.storageQuotaExceeded'), { duration: 10000 })
          }
          if (event.errorCategory === 'file_too_large') {
            toast.error(t('sync.fileTooLarge'), { duration: 10000 })
          }
          if (event.errorCategory === 'note_too_large') {
            // An older main process sends no title; the unnamed message is the
            // fallback, not the default.
            toast.error(
              event.errorNoteTitle
                ? t('sync.noteTooLargeNamed', { title: event.errorNoteTitle })
                : t('sync.noteTooLarge'),
              { duration: 10000, action: activityAction() }
            )
          }
        },
        () => {
          if (!cancelled) void init()
        }
      )
    )

    // Attachment upload failures were emitted to this channel with no listener,
    // so a 58-day outage was completely silent to the user. Surface it.
    cleanups.push(
      onAttachmentUploadFailed((event) => {
        if (cancelled) return
        // A file over the plan limit has an actionable cause, and the generic
        // "it stays on this device" hides it. Older main processes send no
        // category, so anything else keeps the generic message.
        if (event.errorCategory === 'file_too_large') {
          toast.error(t('sync.fileTooLarge'), { duration: 10000, action: activityAction() })
          return
        }
        const filename = event.diskPath.split(/[\\/]/).pop() ?? event.diskPath
        // A failed download leaves this device without the file, so the upload sentence
        // ("It stays on this device") would be false.
        const message =
          event.direction === 'download'
            ? t('sync.attachmentDownloadFailed', { filename })
            : t('sync.attachmentUploadFailed', { filename })
        toast.error(message, {
          duration: 10000,
          action: activityAction(),
          ...(event.reason ? { description: event.reason } : {})
        })
      })
    )

    cleanups.push(
      onUploadProgress((event) => {
        if (cancelled) return
        dispatch({
          type: 'UPLOAD_PROGRESS',
          key: event.diskPath ?? event.attachmentId,
          progress: event.progress,
          status: event.status
        })
      })
    )

    cleanups.push(
      onDownloadProgress((event) => {
        if (cancelled) return
        dispatch({
          type: 'DOWNLOAD_PROGRESS',
          key: event.diskPath ?? event.attachmentId,
          progress: event.progress,
          status: event.status
        })
      })
    )

    cleanups.push(
      onSessionExpired((event) => {
        // An advisory keeps the session and retries on its own, so it must
        // not send the user into a sign-in they do not need (#2612).
        if (cancelled || !isSessionEndedReason(event.reason)) return
        // A session that is over escalates to a blocking prompt; a toast is
        // too easy to miss.
        setReauthRequired(true)
        dispatch({ type: 'SESSION_EXPIRED', error: t('sync.authExpired') })
      })
    )

    cleanups.push(
      onDeviceRevoked((event) => {
        if (cancelled) return
        dispatch({
          type: 'DEVICE_REVOKED',
          unsyncedCount: event.unsyncedCount,
          error: t('sync.deviceRevoked')
        })
      })
    )

    cleanups.push(
      onQueueCleared(() => {
        if (cancelled) return
        dispatch({ type: 'QUEUE_CLEARED' })
      })
    )

    cleanups.push(
      onClockSkewWarning(() => {
        if (cancelled) return
        dispatch({ type: 'CLOCK_SKEW_WARNING' })
      })
    )

    cleanups.push(
      onSyncedRecords('all', (items) => {
        if (cancelled) return
        dispatch({ type: 'RECORDS_PULLED', lastSyncAt: Date.now(), count: items.length })
      })
    )

    cleanups.push(
      onInitialSyncProgress((event) => {
        if (cancelled) return
        dispatch({
          type: 'INITIAL_SYNC_PROGRESS',
          phase: event.phase,
          current: event.processedItems,
          total: event.totalItems
        })
      })
    )

    cleanups.push(
      onLinkingRequest((event) => {
        if (cancelled) return
        setLinkingRequest(event)
      })
    )

    cleanups.push(
      onLinkingApproved(() => {
        if (cancelled) return
        setLinkingRequest(null)
      })
    )

    cleanups.push(
      onSecurityWarning((event) => {
        if (cancelled) return
        const message = event.permanent
          ? t('sync.securityQuarantinePermanent')
          : t('sync.securityQuarantineRetry')
        toast.error(message, { duration: 8000 })
      })
    )

    cleanups.push(
      onCertificatePinFailed(() => {
        if (cancelled) return
        toast.error(t('sync.certificatePinPaused'), {
          id: 'sync-certificate-pin-failed',
          duration: 15000
        })
      })
    )

    cleanups.push(
      onVaultRecoveryNeeded((event) => {
        if (cancelled) return
        setVaultRecovery(event)
      })
    )

    return () => {
      cancelled = true
      for (const cleanup of cleanups) cleanup()
    }
  }, [authState.status, t, tSettings])

  // Progress entries used to accumulate for the whole session and
  // only cleared on logout. Sweep them on a timer; the reducer returns the same
  // state object when nothing expired, so an idle sweep costs no rerender.
  useEffect(() => {
    if (authState.status !== 'authenticated') return undefined
    const timer = setInterval(() => {
      dispatch({ type: 'PRUNE_STALE', now: Date.now() })
    }, PRUNE_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [authState.status])

  useEffect(() => {
    if (authState.status === 'authenticated' && state.sessionExpired) {
      dispatch({ type: 'CLEAR_ERROR' })
      void syncService.triggerSync().catch(() => {})
    }
  }, [authState.status, state.sessionExpired])

  // A vault switch keeps this window alive but swaps every note, cursor and
  // sync counter under it — including any initial-sync progress the previous
  // vault left behind (its transfer died below 100% or is simply no longer
  // THIS transfer). Main re-emits vault status on open and close; a change of
  // path resets the whole sync panel so stale progress is never shown for
  // vault B. The first event only sets the baseline: at mount the state was
  // just fetched fresh, and remounts must not clear a live transfer. Events
  // that keep the same path (indexing ticks, error flags) reset nothing.
  useEffect(() => {
    let lastPath: string | null | undefined
    return onVaultStatusChanged((status) => {
      if (lastPath !== undefined && lastPath !== status.path) {
        dispatch({ type: 'RESET' })
      }
      lastPath = status.path
    })
  }, [])

  const triggerSync = useCallback(async (): Promise<void> => {
    if (authState.status !== 'authenticated') return
    try {
      announceSyncNowResult(await syncService.triggerSync(), t)
    } catch (err) {
      dispatch({ type: 'SET_ERROR', error: extractErrorMessage(err, t('sync.triggerFailed')) })
    }
  }, [authState.status, t])

  // Main reports the pause in every status it sends, so these only ask for it.
  const pause = useCallback(
    async (surface: SyncControlSurface): Promise<void> => {
      if (authState.status !== 'authenticated') return
      try {
        const result = await syncService.pause(surface)
        if (!result.success) toast.error(t('sync.pauseFailed'))
      } catch (err) {
        dispatch({ type: 'SET_ERROR', error: extractErrorMessage(err, t('sync.pauseFailed')) })
      }
    },
    [authState.status, t]
  )

  const resume = useCallback(
    async (surface: SyncControlSurface): Promise<void> => {
      if (authState.status !== 'authenticated') return
      try {
        const result = await syncService.resume(surface)
        if (!result.success) toast.error(t('sync.resumeFailed'))
      } catch (err) {
        dispatch({ type: 'SET_ERROR', error: extractErrorMessage(err, t('sync.resumeFailed')) })
      }
    },
    [authState.status, t]
  )

  const clearError = useCallback(() => {
    dispatch({ type: 'CLEAR_ERROR' })
  }, [])

  const clearLinkingRequest = useCallback(() => {
    setLinkingRequest(null)
  }, [])

  const dismissDeviceRevoked = useCallback(() => {
    dispatch({ type: 'RESET' })
  }, [])

  const clearVaultRecovery = useCallback(() => {
    setVaultRecovery(null)
  }, [])

  const resolveVaultBinding = useCallback(
    async (choice: VaultBindingChoice): Promise<void> => {
      try {
        const result = await syncAccountService.resolveVaultBinding(choice)
        // The IPC error envelope carries no state; keep the current one then.
        if (result.state) setVaultBinding(result.state)
        if (!result.success) {
          toast.error(extractErrorMessage(result.error, tSettings('vault.binding.dialog.failed')))
        }
      } catch (err) {
        toast.error(extractErrorMessage(err, tSettings('vault.binding.dialog.failed')))
      }
    },
    [tSettings]
  )

  const openVaultBindingPrompt = useCallback(() => {
    setBindingPromptDismissed(false)
  }, [])

  const value = useMemo<SyncContextValue>(
    () => ({
      state,
      triggerSync,
      pause,
      resume,
      clearError,
      linkingRequest,
      clearLinkingRequest,
      dismissDeviceRevoked,
      vaultRecovery,
      clearVaultRecovery,
      vaultBinding,
      resolveVaultBinding,
      openVaultBindingPrompt
    }),
    [
      state,
      triggerSync,
      pause,
      resume,
      clearError,
      linkingRequest,
      clearLinkingRequest,
      dismissDeviceRevoked,
      vaultRecovery,
      clearVaultRecovery,
      vaultBinding,
      resolveVaultBinding,
      openVaultBindingPrompt
    ]
  )

  const handleDeviceRevokedExport = useCallback(async () => {
    toast.info(tSettings('toast.exportNotImplemented'), { duration: 5000 })
  }, [tSettings])

  const handleDeviceRevokedSignOut = useCallback(() => {
    void logout()
  }, [logout])

  // A session that comes back (sign-in, or main proving it was alive all
  // along) leaves nothing to prompt for.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- reauth prompt clears when the external auth state returns to authenticated
    if (authState.status === 'authenticated') setReauthRequired(false)
  }, [authState.status])

  // Keeps the device keys: a device the account still lists signs back in
  // with the email code alone (#2612).
  const handleSessionEndedSignIn = useCallback(() => {
    setReauthRequired(false)
    requestOpenSettings('account')
  }, [])

  const handleVaultRecovered = useCallback(() => {
    setVaultRecovery(null)
    toast.success(t('sync.vaultRecovered'), { duration: 6000 })
    void syncService.triggerSync().catch(() => {})
  }, [t])

  return (
    <SyncContext.Provider value={value}>
      {children}
      <DeviceRevokedDialog
        open={state.deviceRevoked !== null}
        unsyncedCount={state.deviceRevoked?.unsyncedCount ?? 0}
        onExport={handleDeviceRevokedExport}
        onSignOut={handleDeviceRevokedSignOut}
      />
      <VaultRecoveryDialog
        open={vaultRecovery !== null}
        onRecovered={handleVaultRecovered}
        onDismiss={clearVaultRecovery}
        onSignOut={handleDeviceRevokedSignOut}
      />
      <SessionExpiredDialog open={reauthRequired} onSignIn={handleSessionEndedSignIn} />
      <VaultBindingDialog
        state={
          vaultBinding.status === 'needs-decision' && !bindingPromptDismissed ? vaultBinding : null
        }
        onChoose={resolveVaultBinding}
        onDismiss={() => setBindingPromptDismissed(true)}
      />
    </SyncContext.Provider>
  )
}

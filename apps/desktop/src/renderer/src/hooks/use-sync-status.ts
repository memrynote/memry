import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import {
  ArrowUpFromLine,
  CloudSavingDone,
  Loader2,
  Lock,
  Pause,
  CloudOff,
  AlertCircle,
  Cloud,
  type AppIcon
} from '@/lib/icons'
import { useAuthOptional } from '@/contexts/auth-context'
import { pendingEncryptionAction } from '@/contexts/auth-reducer'
import { useSync } from '@/contexts/sync-context'
import { notesService } from '@/services/notes-service'
import { useNowMinute } from '@/hooks/use-now-minute'
import { useT } from '@memry/i18n/renderer'
import type { EncryptionState } from '@memry/contracts/ipc-auth'
import type { SyncControlSurface } from '@memry/contracts/ipc-sync-ops'

type SyncStatusType = 'idle' | 'syncing' | 'paused' | 'error' | 'offline' | 'local_only' | 'unknown'

interface SyncStatusDisplay {
  label: string
  dotColor: string
  IconComponent: AppIcon
  isAnimating: boolean
}

interface SyncActivityInfo {
  pushCount: number
  pullCount: number
}

interface SyncStatusResult extends SyncStatusDisplay {
  status: SyncStatusType
  lastSyncAt: number | null
  pendingCount: number
  localOnlyCount: number
  error: string | null
  sessionExpired: boolean
  /** Pushes abort until signing in again re-runs device key setup (#2866). */
  deviceKeysMissing: boolean
  clockSkewDetected: boolean
  initialSyncProgress: { current: number; total: number } | null
  syncActivity: SyncActivityInfo
  lastSyncLabel: string
  hasIssues: boolean
  /** See `isSyncStalled`. */
  stalled: boolean
  encryptionState: EncryptionState
  triggerSync: () => Promise<void>
  pause: (surface: SyncControlSurface) => Promise<void>
  resume: (surface: SyncControlSurface) => Promise<void>
  clearError: () => void
}

const STATUS_MAP: Record<string, Omit<SyncStatusDisplay, 'label'> & { labelKey: string }> = {
  idle: {
    labelKey: 'account.sync.statuses.synced',
    dotColor: 'bg-green-500',
    IconComponent: CloudSavingDone,
    isAnimating: false
  },
  syncing: {
    labelKey: 'account.sync.statuses.syncing',
    dotColor: 'bg-blue-500',
    IconComponent: Loader2,
    isAnimating: true
  },
  paused: {
    labelKey: 'account.sync.statuses.paused',
    dotColor: 'bg-yellow-500',
    IconComponent: Pause,
    isAnimating: false
  },
  error: {
    labelKey: 'account.sync.statuses.syncError',
    dotColor: 'bg-red-500',
    IconComponent: AlertCircle,
    isAnimating: false
  },
  offline: {
    labelKey: 'account.sync.statuses.offline',
    dotColor: 'bg-gray-400',
    IconComponent: CloudOff,
    isAnimating: false
  },
  // Free plan: main gates the sync runtime and reports `local_only`, a status
  // outside the renderer SyncStatus union (see use-home-seed-gate.ts).
  local_only: {
    labelKey: 'account.sync.statuses.localOnly',
    dotColor: 'bg-gray-400',
    IconComponent: CloudOff,
    isAnimating: false
  },
  unknown: {
    labelKey: 'account.sync.statuses.connecting',
    dotColor: 'bg-gray-400',
    IconComponent: Cloud,
    isAnimating: false
  }
}

const FALLBACK_DISPLAY = STATUS_MAP.unknown

/** A healthy device completes a pull at least every five minutes; three missed read as stalled. */
const SYNC_STALL_AFTER_MS = 15 * 60_000

/**
 * Idle with changes waiting, and no sync has completed for longer than a
 * healthy device ever goes (#3382). Idle is what the engine reports while it
 * believes all is well, so this is the one state where a stall would show as
 * Synced. A device that never synced has no clock to measure from.
 */
function isSyncStalled(
  sync: { status: string; pendingCount: number; lastSyncAt: number | null },
  now: number
): boolean {
  return (
    sync.status === 'idle' &&
    sync.pendingCount > 0 &&
    sync.lastSyncAt !== null &&
    now - sync.lastSyncAt > SYNC_STALL_AFTER_MS
  )
}

export function useSyncStatus(): SyncStatusResult {
  const { t } = useT('settings')
  const auth = useAuthOptional()
  const { state, triggerSync, pause, resume, clearError } = useSync()
  const encryptionState: EncryptionState =
    auth?.state.status === 'authenticated' ? auth.state.encryptionState : 'not-required'
  const isFreeAccount =
    auth?.state.status === 'authenticated' && auth.state.encryptionState === 'not-required'
  const encryptionAction = pendingEncryptionAction(encryptionState)
  const {
    status,
    lastSyncAt,
    pendingCount,
    error,
    errorCategory,
    sessionExpired,
    clockSkewDetected,
    initialSyncProgress,
    syncActivity
  } = state
  const deviceKeysMissing = status === 'error' && errorCategory === 'device_keys_missing'
  const now = useNowMinute()
  const stalled = isSyncStalled({ status, pendingCount, lastSyncAt }, now)

  const { data: localOnlyData } = useQuery({
    queryKey: ['notes', 'localOnlyCount'],
    queryFn: () => notesService.getLocalOnlyCount(),
    staleTime: 30_000,
    refetchOnWindowFocus: true
  })
  const localOnlyCount = localOnlyData?.count ?? 0

  const display = useMemo((): SyncStatusDisplay => {
    if (encryptionAction) {
      return {
        label: t(
          encryptionAction === 'unlock-needed'
            ? 'account.sync.statuses.unlockRequired'
            : 'account.sync.statuses.setupRequired'
        ),
        dotColor: 'bg-amber-500',
        IconComponent: Lock,
        isAnimating: false
      }
    }

    if (isFreeAccount) {
      return {
        ...STATUS_MAP.local_only,
        label: t(STATUS_MAP.local_only.labelKey)
      }
    }

    if (status === 'syncing') {
      const { pushCount, pullCount } = syncActivity
      const hasActivity = pushCount > 0 || pullCount > 0
      const parts: string[] = []
      if (pushCount > 0) parts.push(t('account.sync.statuses.pushed', { count: pushCount }))
      if (pullCount > 0) parts.push(t('account.sync.statuses.pulled', { count: pullCount }))

      return {
        label: hasActivity
          ? t('account.sync.statuses.pushedPulled', { parts: parts.join(', ') })
          : t('account.sync.statuses.syncing'),
        dotColor: 'bg-blue-500',
        IconComponent: Loader2,
        isAnimating: true
      }
    }

    if (status === 'idle' && pendingCount > 0) {
      return {
        label: t('account.sync.statuses.changesPending', { count: pendingCount }),
        dotColor: 'bg-amber-500',
        IconComponent: ArrowUpFromLine,
        isAnimating: false
      }
    }

    if (status === 'offline' && pendingCount > 0) {
      return {
        label: t('account.sync.statuses.offlinePending', { count: pendingCount }),
        dotColor: 'bg-gray-400',
        IconComponent: CloudOff,
        isAnimating: false
      }
    }

    if (deviceKeysMissing) {
      return { ...STATUS_MAP.error, label: t('account.sync.statuses.deviceKeysMissing') }
    }

    const nextDisplay = STATUS_MAP[status] ?? FALLBACK_DISPLAY
    return {
      ...nextDisplay,
      label: t(nextDisplay.labelKey)
    }
  }, [encryptionAction, isFreeAccount, status, pendingCount, syncActivity, deviceKeysMissing, t])

  const lastSyncLabel = useMemo(
    () =>
      lastSyncAt
        ? formatDistanceToNow(lastSyncAt, { addSuffix: true })
        : t('account.sync.statuses.never'),
    [lastSyncAt, t]
  )

  const hasIssues = useMemo(() => !!error || sessionExpired, [error, sessionExpired])

  return {
    status,
    lastSyncAt,
    pendingCount,
    localOnlyCount,
    error,
    sessionExpired,
    deviceKeysMissing,
    clockSkewDetected,
    initialSyncProgress,
    syncActivity,
    ...display,
    lastSyncLabel,
    hasIssues,
    stalled,
    encryptionState,
    triggerSync,
    pause,
    resume,
    clearError
  }
}

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'

type EventCallback = (event: Record<string, unknown>) => void
type VoidCallback = () => void

let syncStatusListeners: EventCallback[] = []
let uploadProgressListeners: EventCallback[] = []
let downloadProgressListeners: EventCallback[] = []
let attachmentUploadFailedListeners: EventCallback[] = []
type SyncedRecordsCallback = (items: Array<Record<string, unknown>>) => void
let syncedRecordsListeners: SyncedRecordsCallback[] = []
const pulledTask = (itemId: string) => ({ itemId, type: 'task', itemOperation: 'update' })
let initialSyncProgressListeners: EventCallback[] = []
let queueClearedListeners: VoidCallback[] = []
let clockSkewWarningListeners: VoidCallback[] = []
let securityWarningListeners: EventCallback[] = []
let certificatePinFailedListeners: VoidCallback[] = []
let vaultStatusListeners: EventCallback[] = []
let statusListening: (() => void) | undefined
let i18n: I18nInstance

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn()
}))

const logoutMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const openEncryptionPromptMock = vi.hoisted(() => vi.fn())

vi.mock('./auth-context', () => ({
  useAuth: vi.fn().mockReturnValue({
    state: {
      status: 'authenticated',
      encryptionState: 'ready',
      encryptionPromptOpen: false
    },
    logout: logoutMock,
    openEncryptionPrompt: openEncryptionPromptMock
  })
}))

vi.mock('@/components/sync/encryption-setup-modal', () => ({
  EncryptionSetupModal: () => <div data-testid="encryption-setup-modal-stub" />
}))

vi.mock('@/components/sync/device-revoked-dialog', () => ({
  DeviceRevokedDialog: ({
    open,
    unsyncedCount,
    onExport,
    onSignOut
  }: {
    open: boolean
    unsyncedCount: number
    onExport: () => void
    onSignOut: () => void
  }) =>
    open ? (
      <div>
        <p>revoked:{unsyncedCount}</p>
        <button type="button" onClick={onExport}>
          export
        </button>
        <button type="button" onClick={onSignOut}>
          sign out
        </button>
      </div>
    ) : null
}))

vi.mock('sonner', () => ({
  toast: toastMock
}))

// The account's events, keyed by the service function that subscribes to them.
const accountEvents = vi.hoisted(() => new Map<string, Array<(event: never) => void>>())
// The `onListening` callbacks, run when a test makes the event live on the page.
const accountListening = vi.hoisted(() => new Map<string, Array<() => void>>())
const mockAccount = vi.hoisted(() => ({
  getVaultBinding: vi.fn(),
  resolveVaultBinding: vi.fn()
}))

vi.mock('@/services/sync-account-service', () => {
  const subscribe =
    (name: string) =>
    (cb: (event: never) => void, onListening?: () => void): (() => void) => {
      accountEvents.set(name, [...(accountEvents.get(name) ?? []), cb])
      if (onListening) {
        accountListening.set(name, [...(accountListening.get(name) ?? []), onListening])
      }
      return () =>
        accountEvents.set(
          name,
          (accountEvents.get(name) ?? []).filter((l) => l !== cb)
        )
    }
  return {
    syncAccountService: mockAccount,
    onSessionExpired: subscribe('sessionExpired'),
    onDeviceRevoked: subscribe('deviceRevoked'),
    onVaultBindingChanged: subscribe('vaultBinding'),
    onVaultRecoveryNeeded: subscribe('vaultRecovery')
  }
})

vi.mock('@/services/attachment-events', () => ({
  onAttachmentUploadFailed: (cb: EventCallback): (() => void) => {
    attachmentUploadFailedListeners.push(cb)
    return () => {
      attachmentUploadFailedListeners = attachmentUploadFailedListeners.filter((l) => l !== cb)
    }
  },
  onUploadProgress: (cb: EventCallback): (() => void) => {
    uploadProgressListeners.push(cb)
    return () => {
      uploadProgressListeners = uploadProgressListeners.filter((l) => l !== cb)
    }
  },
  onDownloadProgress: (cb: EventCallback): (() => void) => {
    downloadProgressListeners.push(cb)
    return () => {
      downloadProgressListeners = downloadProgressListeners.filter((l) => l !== cb)
    }
  }
}))

const listenersOf = (name: string): EventCallback[] =>
  (accountEvents.get(name) ?? []) as unknown as EventCallback[]

const mockSyncOps = vi.hoisted(() => ({
  getStatus: vi.fn(),
  triggerSync: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn()
}))

// Each subscribe reads its listener list when the provider calls it, after the lists exist.
vi.mock('@/services/sync-service', () => {
  const subscribe =
    <T,>(list: () => T[], set: (next: T[]) => void) =>
    (cb: T): (() => void) => {
      set([...list(), cb])
      return () => set(list().filter((l) => l !== cb))
    }
  return {
    syncService: mockSyncOps,
    onSyncStatusChanged: (cb: EventCallback, onListening?: () => void): (() => void) => {
      statusListening = onListening
      return subscribe(
        () => syncStatusListeners,
        (next) => (syncStatusListeners = next)
      )(cb)
    },
    onSyncedRecords: (_types: unknown, cb: SyncedRecordsCallback): (() => void) =>
      subscribe(
        () => syncedRecordsListeners,
        (next) => (syncedRecordsListeners = next)
      )(cb),
    onInitialSyncProgress: subscribe(
      () => initialSyncProgressListeners,
      (next) => (initialSyncProgressListeners = next)
    ),
    onQueueCleared: subscribe(
      () => queueClearedListeners,
      (next) => (queueClearedListeners = next)
    ),
    onClockSkewWarning: subscribe(
      () => clockSkewWarningListeners,
      (next) => (clockSkewWarningListeners = next)
    ),
    onSecurityWarning: subscribe(
      () => securityWarningListeners,
      (next) => (securityWarningListeners = next)
    ),
    onCertificatePinFailed: subscribe(
      () => certificatePinFailedListeners,
      (next) => (certificatePinFailedListeners = next)
    )
  }
})

beforeEach(async () => {
  i18n = await createRendererI18n({ locale: 'en' })
  toastMock.error.mockClear()
  toastMock.info.mockClear()
  mockSyncOps.getStatus.mockResolvedValue({
    status: 'idle',
    lastSyncAt: null,
    pendingCount: 0,
    error: undefined
  })
  mockSyncOps.triggerSync.mockResolvedValue({ success: true })
  mockSyncOps.pause.mockResolvedValue({ success: true, wasPaused: false })
  mockSyncOps.resume.mockResolvedValue({ success: true, pendingCount: 0 })
  mockAccount.getVaultBinding.mockResolvedValue({ status: 'bound' })
  mockAccount.resolveVaultBinding.mockReset()
  accountEvents.clear()
  accountListening.clear()

  syncStatusListeners = []
  statusListening = undefined
  uploadProgressListeners = []
  downloadProgressListeners = []
  attachmentUploadFailedListeners = []
  syncedRecordsListeners = []
  initialSyncProgressListeners = []
  queueClearedListeners = []
  clockSkewWarningListeners = []
  securityWarningListeners = []
  certificatePinFailedListeners = []
  vaultStatusListeners = []
  logoutMock.mockClear()
  openEncryptionPromptMock.mockClear()
  vi.mocked(useAuth).mockReturnValue({
    state: {
      status: 'authenticated',
      encryptionState: 'ready',
      encryptionPromptOpen: false
    },
    logout: logoutMock,
    openEncryptionPrompt: openEncryptionPromptMock
  } as never)

  const api = (window as unknown as { api: Record<string, unknown> }).api
  api.onVaultStatusChanged = vi.fn((cb: EventCallback) => {
    vaultStatusListeners.push(cb)
    return () => {
      vaultStatusListeners = vaultStatusListeners.filter((l) => l !== cb)
    }
  })
})

import { useAuth } from './auth-context'
import { onOpenSettingsRequested } from '@/lib/settings-navigation'
import {
  finishFirstRunWizard,
  startFirstRunWizard
} from '@/components/onboarding-wizard/first-run-store'
import { useHomeSeedGate } from '@/hooks/use-home-seed-gate'
import {
  SyncProvider,
  useSync,
  syncReducer,
  initialState,
  SYNC_PROGRESS_RETENTION_MS
} from './sync-context'

function wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <SyncProvider>{children}</SyncProvider>
    </I18nextProvider>
  )
}

describe('SyncProvider', () => {
  describe('#given authenticated user #when mounted', () => {
    it('#then fetches initial sync status', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))
    })

    // #4270: a Tauri listener goes live only when main answers `listen`; a status sent between
    // the first read and then reaches nobody, so the provider reads again once it listens.
    it('#then reads the status again once the status listener is live', async () => {
      mockSyncOps.getStatus
        .mockResolvedValueOnce({ status: 'syncing', pendingCount: 2 })
        .mockResolvedValue({ status: 'idle', pendingCount: 0 })
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('syncing'))

      act(() => statusListening?.())

      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))
      expect(result.current.state.pendingCount).toBe(0)
    })
  })

  describe('#given the open vault needs a sync decision', () => {
    const needsDecision = {
      status: 'needs-decision',
      accountVaultCount: 1,
      mergeTarget: { vaultUuid: 'account-vault', name: 'Main' }
    }

    it('#then asks at mount when main decided before the window listened', async () => {
      mockAccount.getVaultBinding.mockResolvedValue(needsDecision)
      const { result } = renderHook(() => useSync(), { wrapper })

      await vi.waitFor(() => expect(result.current.vaultBinding).toEqual(needsDecision))
      expect(screen.getByText('Sync this vault to your account?')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Merge into “Main”' })).toBeTruthy()
    })

    it('#then asks when main decided after the first read but before the listener went live', async () => {
      mockAccount.getVaultBinding
        .mockResolvedValueOnce({ status: 'bound' })
        .mockResolvedValue(needsDecision)
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))
      await vi.waitFor(() => expect(result.current.vaultBinding).toEqual({ status: 'bound' }))

      // The decision's event went out before the listener was live and reached nobody.
      act(() => {
        for (const live of accountListening.get('vaultBinding') ?? []) live()
      })

      await vi.waitFor(() => expect(result.current.vaultBinding).toEqual(needsDecision))
      expect(screen.getByText('Sync this vault to your account?')).toBeTruthy()
    })

    it('#then keeps an event newer than a read still in flight', async () => {
      let answerRead: (state: unknown) => void = () => undefined
      mockAccount.getVaultBinding.mockReturnValue(
        new Promise((resolve) => {
          answerRead = resolve
        })
      )
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of listenersOf('vaultBinding')) cb(needsDecision)
      })
      await act(async () => answerRead({ status: 'bound' }))

      expect(result.current.vaultBinding).toEqual(needsDecision)
    })

    it('#then sends the choice and takes the state main answers with', async () => {
      mockAccount.resolveVaultBinding.mockResolvedValue({
        success: true,
        state: { status: 'local-only' }
      })
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of listenersOf('vaultBinding')) cb(needsDecision)
      })
      act(() => {
        screen.getByRole('button', { name: 'Keep on this device' }).click()
      })

      await vi.waitFor(() => expect(result.current.vaultBinding).toEqual({ status: 'local-only' }))
      expect(mockAccount.resolveVaultBinding).toHaveBeenCalledWith('local')
      expect(screen.queryByText('Sync this vault to your account?')).toBeNull()
    })

    it('#then keeps the current state and reports when main refuses', async () => {
      mockAccount.resolveVaultBinding.mockResolvedValue({ success: false, error: 'nope' })
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))
      act(() => {
        for (const cb of listenersOf('vaultBinding')) cb(needsDecision)
      })

      await act(async () => {
        await result.current.resolveVaultBinding('sync')
      })

      expect(result.current.vaultBinding).toEqual(needsDecision)
      expect(toastMock.error).toHaveBeenCalled()
    })
  })

  // #3382: the result used to be dropped, so a Sync Now that moved nothing
  // looked exactly like one that worked, from the popover and the palette alike.
  describe('#given Sync Now moved nothing #when it answers', () => {
    it.each([
      ['offline', 'info', 'You are offline. Changes will sync when you reconnect.'],
      ['busy', 'info', 'Sync is already running. Try again in a moment.'],
      ['paused', 'info', 'Sync was paused while it ran. Resume it from the sync menu.'],
      ['unavailable', 'error', 'Sync engine not initialized. Open a vault to start sync.']
    ] as const)('#then a %s answer says why in a toast', async (reason, kind, message) => {
      mockSyncOps.triggerSync.mockResolvedValueOnce({
        success: false,
        reason,
        ...(reason === 'unavailable' && { error: 'errors:sync.engineNotInitialized' })
      })
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      await act(async () => {
        await result.current.triggerSync()
      })

      expect(toastMock[kind].mock.calls.at(-1)?.[0]).toBe(message)
      expect(result.current.state.status).toBe('idle')
    })

    it('#then a signed-out answer offers the account settings', async () => {
      mockSyncOps.triggerSync.mockResolvedValueOnce({ success: false, reason: 'signed_out' })
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      await act(async () => {
        await result.current.triggerSync()
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        'Sync needs you to sign in again on this device.',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Open settings' }) })
      )
      const lastErrorCall = toastMock.error.mock.calls.at(-1)
      if (!lastErrorCall) throw new Error('toast.error was never called')
      const { action } = lastErrorCall[1] as {
        action: { onClick: () => void }
      }
      const opened = vi.fn()
      const unsubscribe = onOpenSettingsRequested(opened)
      action.onClick()
      unsubscribe()
      expect(opened).toHaveBeenCalledWith('account')
    })

    it('#then a sync that delivered stays quiet', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      await act(async () => {
        await result.current.triggerSync()
      })

      expect(toastMock.error).not.toHaveBeenCalled()
      expect(toastMock.info).not.toHaveBeenCalled()
    })

    it('#then redirects triggerSync to openEncryptionPrompt when encryption setup or unlock is needed', async () => {
      vi.mocked(useAuth).mockReturnValue({
        state: {
          status: 'authenticated',
          encryptionState: 'setup-needed',
          encryptionPromptOpen: false
        },
        logout: logoutMock,
        openEncryptionPrompt: openEncryptionPromptMock
      } as never)
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      await act(async () => {
        await result.current.triggerSync()
      })

      expect(openEncryptionPromptMock).toHaveBeenCalledTimes(1)
      expect(mockSyncOps.triggerSync).not.toHaveBeenCalled()
    })

    it('#then mounts EncryptionSetupModal when prompt is open and suppresses it during first-run onboarding', async () => {
      vi.mocked(useAuth).mockReturnValue({
        state: {
          status: 'authenticated',
          encryptionState: 'setup-needed',
          encryptionPromptOpen: true
        },
        logout: logoutMock,
        openEncryptionPrompt: openEncryptionPromptMock
      } as never)
      const { rerender } = renderHook(() => useSync(), { wrapper })
      expect(screen.getByTestId('encryption-setup-modal-stub')).toBeInTheDocument()

      act(() => startFirstRunWizard())
      rerender()
      expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()

      act(() => finishFirstRunWizard())
      rerender()
      expect(screen.getByTestId('encryption-setup-modal-stub')).toBeInTheDocument()
    })
  })

  describe('#given upload progress event #when listening', () => {
    it('#then updates uploadProgress state', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of uploadProgressListeners) {
          cb({ attachmentId: 'att-1', progress: 50, status: 'uploading' })
        }
      })

      expect(result.current.state.uploadProgress).toEqual({
        'att-1': { progress: 50, status: 'uploading' }
      })
    })

    it('#then keys the entry by the file main names (#3535)', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of uploadProgressListeners) {
          cb({
            attachmentId: 'att-1',
            diskPath: 'attachments/n1/report.pdf',
            progress: 50,
            status: 'uploading'
          })
        }
        for (const cb of downloadProgressListeners) {
          cb({
            attachmentId: 'att-2',
            diskPath: 'attachments/n1/photo.png',
            progress: 75,
            status: 'decrypting'
          })
        }
      })

      expect(result.current.state.uploadProgress).toEqual({
        'attachments/n1/report.pdf': { progress: 50, status: 'uploading' }
      })
      expect(result.current.state.downloadProgress).toEqual({
        'attachments/n1/photo.png': { progress: 75, status: 'decrypting' }
      })
    })
  })

  describe('#given the vault recovery event #when listening', () => {
    it('#then holds the event for the recovery dialog until it is dismissed', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(listenersOf('vaultRecovery').length).toBeGreaterThan(0))

      act(() => {
        for (const cb of listenersOf('vaultRecovery')) cb({ reason: 'master-key-missing' })
      })
      expect(result.current.vaultRecovery).toEqual({ reason: 'master-key-missing' })

      act(() => result.current.clearVaultRecovery())
      expect(result.current.vaultRecovery).toBeNull()
    })
  })

  describe('#given attachment upload failed event #when listening', () => {
    it('#then shows a toast naming the file', async () => {
      // Nothing listened to this channel for 58 days, so a total attachment
      // upload outage was silent. Pin that it surfaces.
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of attachmentUploadFailedListeners) {
          cb({
            noteId: 'note-1',
            diskPath: '/vault/attachments/report.pdf',
            error: 'File exceeds the plus plan file size limit'
          })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining('report.pdf'),
        expect.objectContaining({ duration: 10000 })
      )
    })

    it('#then says the download failed when the file was coming to this device', async () => {
      // "It stays on this device" is the upload sentence: a failed download means this device
      // is the one missing the bytes (#3535).
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of attachmentUploadFailedListeners) {
          cb({
            noteId: 'note-1',
            diskPath: '/vault/attachments/lock2.wav',
            error: 'attachment file: os error 32',
            direction: 'download'
          })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        i18n.t('errors:sync.attachmentDownloadFailed', { filename: 'lock2.wav' }),
        expect.objectContaining({ duration: 10000, action: expect.anything() })
      )
      expect(toastMock.error).not.toHaveBeenCalledWith(
        expect.stringContaining('stays on this device'),
        expect.anything()
      )
    })

    it('#then says why when Rust sends a reason', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of attachmentUploadFailedListeners) {
          cb({
            noteId: 'note-1',
            diskPath: 'attachments/note-1/sunset.png',
            error: 'errors:attachment.textInMediaFile',
            reason: 'Holds text'
          })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining('sunset.png'),
        expect.objectContaining({ description: 'Holds text' })
      )
    })

    it('#then shows the plan-limit toast when the failure is file_too_large', async () => {
      // The whole point of the `file_too_large` category is that the user learns
      // the file is over their plan limit. The generic "it stays on this device"
      // toast tells them nothing actionable, so this must not be what they see.
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of attachmentUploadFailedListeners) {
          cb({
            noteId: 'note-1',
            diskPath: '/vault/attachments/report.pdf',
            error: 'File is larger than your plan allows: 50 MB exceeds 5 MB',
            errorCategory: 'file_too_large'
          })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        i18n.t('errors:sync.fileTooLarge'),
        expect.objectContaining({ duration: 10000 })
      )
      // ...and not the generic one, which would bury the actual cause.
      expect(toastMock.error).not.toHaveBeenCalledWith(
        expect.stringContaining('stays on this device'),
        expect.anything()
      )
    })

    it('#then falls back to the generic toast when no category is sent', async () => {
      // Backward compatibility: an older main process sends the event with no
      // errorCategory. That must still produce the generic toast, not a crash
      // and not a silently-dropped failure.
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of attachmentUploadFailedListeners) {
          cb({
            noteId: 'note-1',
            diskPath: '/vault/attachments/report.pdf',
            error: 'Network unreachable'
          })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining('report.pdf'),
        expect.objectContaining({ duration: 10000 })
      )
    })
  })

  describe('#given download progress event #when listening', () => {
    it('#then updates downloadProgress state', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of downloadProgressListeners) {
          cb({ attachmentId: 'att-2', progress: 75, status: 'downloading' })
        }
      })

      expect(result.current.state.downloadProgress).toEqual({
        'att-2': { progress: 75, status: 'downloading' }
      })
    })
  })

  describe('#given status-changed event #when listening', () => {
    it('#then updates state from event data', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({ status: 'syncing', pendingCount: 5, lastSyncAt: 1000 })
        }
      })

      expect(result.current.state.status).toBe('syncing')
      expect(result.current.state.pendingCount).toBe(5)
      expect(result.current.state.lastSyncAt).toBe(1000)
    })

    it('#then translates errors namespace payloads before storing them', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(result.current.state.status).toBe('idle'))

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({
            status: 'error',
            pendingCount: 0,
            error: 'errors:sync.networkOffline'
          })
        }
      })

      expect(result.current.state.error).toBe(
        'You are offline. Changes will sync when you reconnect.'
      )
    })
  })

  describe('#given global sync events #when listening', () => {
    it('#then uses errors namespace messages for storage quota toasts', async () => {
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(syncStatusListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({ status: 'error', pendingCount: 0, errorCategory: 'storage_quota_exceeded' })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        'Your sync storage is full. Free up space or upgrade your plan.',
        { duration: 10000 }
      )
    })

    it('#then shows the note-too-large toast for note_too_large status errors', async () => {
      // A 413 from the body-limit middleware is a payload problem, not a quota
      // problem. Telling the user to free up space would never fix it.
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(syncStatusListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({ status: 'error', pendingCount: 0, errorCategory: 'note_too_large' })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        'A note is too large to sync. Splitting it into smaller notes will fix this.',
        expect.objectContaining({ duration: 10000 })
      )
    })

    it('#then offers the vault activity log from the too-large toast', async () => {
      // The toast is gone in ten seconds; the activity log keeps the failure.
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(syncStatusListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({ status: 'error', pendingCount: 0, errorCategory: 'note_too_large' })
        }
      })

      const options = toastMock.error.mock.calls.at(-1)?.[1] as {
        action: { label: string; onClick: () => void }
      }
      expect(options.action.label).toBe('Details')
      const opened = vi.fn()
      const unsubscribe = onOpenSettingsRequested(opened)
      options.action.onClick()
      unsubscribe()
      expect(opened).toHaveBeenCalledWith('vault:activity')
    })

    it('#then names the note when the main process reports which one is too large', async () => {
      // "A note is too large" with no name leaves the user nothing to act on.
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(syncStatusListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({
            status: 'error',
            pendingCount: 0,
            errorCategory: 'note_too_large',
            errorNoteTitle: 'Server log dump'
          })
        }
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        '"Server log dump" is too large to sync. Splitting it into smaller notes will fix this.',
        expect.objectContaining({ duration: 10000 })
      )
    })

    it('#then translates session and device revoked state errors', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(listenersOf('sessionExpired').length).toBeGreaterThan(0))

      // #2612: an advisory keeps the session, so nothing may tell the user to
      // sign in again.
      act(() => {
        for (const cb of listenersOf('sessionExpired')) cb({ reason: 'token_expired' })
      })
      expect(toastMock.error).not.toHaveBeenCalled()
      expect(result.current.state.sessionExpired).toBe(false)
      expect(screen.queryByText('Your session has ended')).toBeNull()

      act(() => {
        for (const cb of listenersOf('deviceRevoked')) cb({ unsyncedCount: 2 })
      })
      await vi.waitFor(() =>
        expect(result.current.state.error).toBe('This device has been removed from your account.')
      )
    })

    it('#then prompts for re-auth instead of a toast when the refresh token is rejected', async () => {
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(listenersOf('sessionExpired').length).toBeGreaterThan(0))

      act(() => {
        for (const cb of listenersOf('sessionExpired')) cb({ reason: 'refresh_rejected' })
      })

      await screen.findByText('Your session has ended')
      expect(toastMock.error).not.toHaveBeenCalledWith(
        'Your session has expired. Sign in again to continue syncing.',
        { duration: 8000 }
      )
    })

    // #2612: signing out here deleted the vault key and signing key, so the
    // next sign-in always asked for the recovery phrase.
    it('#then signs in again from the re-auth prompt without deleting the device keys', async () => {
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(listenersOf('sessionExpired').length).toBeGreaterThan(0))
      const opened = vi.fn()
      const unsubscribe = onOpenSettingsRequested(opened)

      act(() => {
        for (const cb of listenersOf('sessionExpired')) cb({ reason: 'refresh_rejected' })
      })
      const signIn = await screen.findByRole('button', { name: 'Sign in again' })
      act(() => {
        signIn.click()
      })

      expect(logoutMock).not.toHaveBeenCalled()
      expect(opened).toHaveBeenCalledWith('account')
      await vi.waitFor(() => expect(screen.queryByText('Your session has ended')).toBeNull())
      unsubscribe()
    })

    it('#then records queue clears, item activity, and initial sync progress', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(syncStatusListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'syncing', pendingCount: 4 })
        for (const cb of syncedRecordsListeners) cb([pulledTask('t1'), pulledTask('t2')])
        for (const cb of initialSyncProgressListeners) {
          cb({ phase: 'notes', processedItems: 2, totalItems: 5 })
        }
      })

      expect(result.current.state.syncActivity).toEqual({ pushCount: 0, pullCount: 2 })
      expect(result.current.state.initialSyncProgress).toEqual({
        phase: 'notes',
        current: 2,
        total: 5
      })

      act(() => {
        for (const cb of queueClearedListeners) cb()
        for (const cb of clockSkewWarningListeners) cb()
        for (const cb of initialSyncProgressListeners) {
          cb({ phase: 'complete', processedItems: 5, totalItems: 5 })
        }
        for (const cb of syncStatusListeners) cb({ status: 'idle', pendingCount: 9 })
      })

      expect(result.current.state.pendingCount).toBe(9)
      expect(result.current.state.clockSkewDetected).toBe(true)
      expect(result.current.state.initialSyncProgress).toBeNull()

      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'syncing', pendingCount: 9 })
      })
      expect(result.current.state.syncActivity).toEqual({ pushCount: 0, pullCount: 0 })
    })

    // Main sends one event per committed page and the renderer coalesces them for 150 ms, so the
    // last page's count lands after the status already left `syncing`. It belongs to the finished
    // cycle and must not show in the next one's "N pulled".
    it('#then keeps a count that lands after a cycle ended out of the next cycle', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(syncStatusListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'syncing', pendingCount: 0 })
        for (const cb of syncedRecordsListeners) cb([pulledTask('t1')])
        for (const cb of syncStatusListeners) cb({ status: 'idle', pendingCount: 0 })
      })
      act(() => {
        for (const cb of syncedRecordsListeners) cb([pulledTask('t2'), pulledTask('t3')])
      })
      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'syncing', pendingCount: 0 })
      })

      expect(result.current.state.syncActivity).toEqual({ pushCount: 0, pullCount: 0 })

      act(() => {
        for (const cb of syncedRecordsListeners) cb([pulledTask('t4')])
      })
      expect(result.current.state.syncActivity).toEqual({ pushCount: 0, pullCount: 1 })
    })

    it('#then clears a dismissed device revocation', async () => {
      const { result } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(listenersOf('deviceRevoked').length).toBeGreaterThan(0))

      act(() => {
        for (const cb of listenersOf('deviceRevoked')) cb({ unsyncedCount: 7 })
      })
      expect(result.current.state.deviceRevoked).toEqual({ unsyncedCount: 7 })

      act(() => result.current.dismissDeviceRevoked())
      expect(result.current.state.deviceRevoked).toBeNull()
      expect(result.current.state.status).toBe('unknown')
    })

    it('#then surfaces command failures and ignores commands when signed out', async () => {
      const { result, rerender } = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => {
        expect(result.current.state.status).toBe('idle')
      })

      mockSyncOps.triggerSync.mockRejectedValueOnce(new Error('trigger broke'))
      await act(async () => {
        await result.current.triggerSync()
      })
      expect(result.current.state.error).toBe('trigger broke')

      act(() => result.current.clearError())
      expect(result.current.state.status).toBe('idle')

      mockSyncOps.pause.mockRejectedValueOnce(new Error('pause broke'))
      await act(async () => {
        await result.current.pause('popover')
      })
      expect(result.current.state.error).toBe('pause broke')

      mockSyncOps.resume.mockRejectedValueOnce(new Error('resume broke'))
      await act(async () => {
        await result.current.resume('popover')
      })
      expect(result.current.state.error).toBe('resume broke')

      // No engine to pause: main refuses without throwing, and the click must
      // not look like it worked.
      mockSyncOps.pause.mockResolvedValueOnce({ success: false, wasPaused: false })
      await act(async () => {
        await result.current.pause('popover')
      })
      expect(toastMock.error).toHaveBeenCalledWith('Failed to pause sync')

      vi.mocked(useAuth).mockReturnValue({
        state: { status: 'unauthenticated' },
        logout: logoutMock
      } as never)
      rerender()
      await act(async () => {
        await result.current.triggerSync()
        await result.current.pause('popover')
        await result.current.resume('popover')
      })
      expect(mockSyncOps.triggerSync).toHaveBeenCalledTimes(1)
      expect(mockSyncOps.pause).toHaveBeenCalledTimes(2)
      expect(mockSyncOps.resume).toHaveBeenCalledTimes(1)
    })

    it('#then exposes device revoked export and sign-out actions through the dialog', async () => {
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(listenersOf('deviceRevoked').length).toBeGreaterThan(0))

      act(() => {
        for (const cb of listenersOf('deviceRevoked')) cb({ unsyncedCount: 3 })
      })

      await vi.waitFor(() => expect(document.body).toHaveTextContent('revoked:3'))
      screen.getByText('export').click()
      screen.getByText('sign out').click()

      expect(toastMock.info).toHaveBeenCalledWith('Local data export is not yet implemented', {
        duration: 5000
      })
      expect(logoutMock).toHaveBeenCalled()
    })

    it('#then uses errors namespace messages for security warning toasts', async () => {
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(securityWarningListeners.length).toBeGreaterThan(0))

      act(() => {
        for (const cb of securityWarningListeners) cb({ permanent: false })
      })

      expect(toastMock.error).toHaveBeenCalledWith(
        'A sync item failed signature verification and will be retried.',
        { duration: 8000 }
      )
    })

    // The shared transport reports every failed handshake; sonner replaces a toast with the same id.
    it('#then shows one certificate pin toast for repeated pin failures', async () => {
      renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => expect(certificatePinFailedListeners.length).toBeGreaterThan(0))

      act(() => {
        for (let i = 0; i < 3; i += 1) for (const cb of certificatePinFailedListeners) cb()
      })

      expect(toastMock.error).toHaveBeenCalledTimes(3)
      for (const call of toastMock.error.mock.calls) {
        expect(call).toEqual([
          'Secure connection to sync server could not be verified. Syncing has been paused for your protection.',
          { id: 'sync-certificate-pin-failed', duration: 15000 }
        ])
      }
    })
  })

  describe('#given initial-sync progress on screen #when its transfer ends without a complete event', () => {
    const mountWithProgress = async () => {
      const rendered = renderHook(() => useSync(), { wrapper })
      await vi.waitFor(() => {
        expect(initialSyncProgressListeners.length).toBeGreaterThan(0)
      })
      act(() => {
        for (const cb of initialSyncProgressListeners) {
          cb({ phase: 'notes', processedItems: 12, totalItems: 200 })
        }
      })
      expect(rendered.result.current.state.initialSyncProgress).toEqual({
        phase: 'notes',
        current: 12,
        total: 200
      })
      return rendered
    }

    it('#then an offline-start failure retires the stale progress', async () => {
      // A pull that dies in a rethrowing category never emits phase:'complete'
      // — the skeleton would otherwise outlive the dead transfer.
      const { result } = await mountWithProgress()

      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'offline', pendingCount: 0 })
      })

      expect(result.current.state.initialSyncProgress).toBeNull()
    })

    it('#then an error status retires the stale progress, but the mid-fullSync idle blip does not', async () => {
      const { result } = await mountWithProgress()

      // releaseLock fires a transient idle blip between the pull→push phases
      // of every healthy fullSync; clearing there would flicker the UI.
      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'idle', pendingCount: 0 })
      })
      expect(result.current.state.initialSyncProgress).toEqual({
        phase: 'notes',
        current: 12,
        total: 200
      })

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({ status: 'error', pendingCount: 0, error: 'rate limited' })
        }
      })
      expect(result.current.state.initialSyncProgress).toBeNull()
    })

    it('#then pausing retires the stale progress', async () => {
      const { result } = await mountWithProgress()

      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'paused', pendingCount: 4 })
      })

      expect(result.current.state.status).toBe('paused')
      expect(result.current.state.initialSyncProgress).toBeNull()
    })

    it('#then a vault switch resets so stale progress is never shown for the next vault', async () => {
      const { result } = await mountWithProgress()
      await vi.waitFor(() => expect(vaultStatusListeners.length).toBeGreaterThan(0))
      act(() => {
        for (const cb of vaultStatusListeners) cb({ isOpen: true, path: '/vaults/a' })
      })
      act(() => {
        for (const cb of vaultStatusListeners) cb({ isOpen: true, path: '/vaults/b' })
      })

      expect(result.current.state.initialSyncProgress).toBeNull()
      expect(result.current.state.status).toBe('unknown')
    })

    it('#then vault status events that keep the same path reset nothing', async () => {
      const { result } = await mountWithProgress()
      await vi.waitFor(() => expect(vaultStatusListeners.length).toBeGreaterThan(0))
      act(() => {
        for (const cb of vaultStatusListeners) cb({ isOpen: true, path: '/vaults/a' })
      })
      act(() => {
        for (const cb of vaultStatusListeners) {
          cb({ isOpen: true, path: '/vaults/a', isIndexing: true, indexProgress: 40 })
        }
      })

      expect(result.current.state.initialSyncProgress).toEqual({
        phase: 'notes',
        current: 12,
        total: 200
      })
    })
  })

  // Staging, 2026-09-26: the pre-pull push of the fresh vault's inbox project
  // opened the gate and Home seeded a fifth board before the first pull.
  describe('#given a fresh device that has not completed a pull #when Home asks whether to seed', () => {
    const mountGate = async () => {
      const rendered = renderHook(
        () => ({ lastSyncAt: useSync().state.lastSyncAt, seedAllowed: useHomeSeedGate() }),
        { wrapper }
      )
      await vi.waitFor(() => expect(syncedRecordsListeners.length).toBeGreaterThan(0))
      return rendered
    }

    it('#then items applied mid-pull keep it closed until the pull completes', async () => {
      const { result } = await mountGate()

      act(() => {
        for (const cb of syncStatusListeners) cb({ status: 'syncing', pendingCount: 0 })
        for (const cb of syncedRecordsListeners) cb([pulledTask('t1')])
      })
      expect(result.current).toEqual({ lastSyncAt: null, seedAllowed: false })

      act(() => {
        for (const cb of syncStatusListeners) {
          cb({ status: 'idle', lastSyncAt: 1_790_432_499_000, pendingCount: 0 })
        }
      })
      expect(result.current).toEqual({ lastSyncAt: 1_790_432_499_000, seedAllowed: true })

      vi.spyOn(Date, 'now').mockReturnValue(1_790_432_510_000)
      act(() => {
        for (const cb of syncedRecordsListeners) cb([pulledTask('t2')])
      })
      vi.mocked(Date.now).mockRestore()
      expect(result.current).toEqual({ lastSyncAt: 1_790_432_510_000, seedAllowed: true })
    })
  })
})

describe('syncReducer', () => {
  const uploadEvent = (id: string, progress: number) =>
    ({ type: 'UPLOAD_PROGRESS', key: id, progress, status: 'uploading' }) as const
  const downloadEvent = (id: string, progress: number) =>
    ({ type: 'DOWNLOAD_PROGRESS', key: id, progress, status: 'decrypting' }) as const

  describe('#given many attachments finished transferring #when the sweep runs', () => {
    it('#then retains no completed progress entries', () => {
      let state = initialState
      for (let i = 0; i < 500; i++) {
        state = syncReducer(state, uploadEvent(`att-${i}`, 40))
        state = syncReducer(state, uploadEvent(`att-${i}`, 100))
        state = syncReducer(state, downloadEvent(`dl-${i}`, 100))
      }
      expect(Object.keys(state.uploadProgress ?? {})).toHaveLength(500)
      expect(Object.keys(state.downloadProgress ?? {})).toHaveLength(500)

      state = syncReducer(state, {
        type: 'PRUNE_STALE',
        now: Date.now() + SYNC_PROGRESS_RETENTION_MS
      })

      expect(state.uploadProgress).toBeNull()
      expect(state.downloadProgress).toBeNull()
    })
  })

  describe('#given a transfer still in flight #when the sweep runs', () => {
    it('#then drops only the finished entry', () => {
      let state = syncReducer(initialState, uploadEvent('att-live', 40))
      state = syncReducer(state, uploadEvent('att-done', 100))

      state = syncReducer(state, {
        type: 'PRUNE_STALE',
        now: Date.now() + SYNC_PROGRESS_RETENTION_MS
      })

      expect(state.uploadProgress).toEqual({ 'att-live': { progress: 40, status: 'uploading' } })
    })

    it('#then drops a transfer that ended below 100% and keeps a silent one', () => {
      let state = syncReducer(initialState, uploadEvent('att-dead', 40))
      state = syncReducer(state, uploadEvent('att-waiting', 40))
      // A transfer that is only waiting for the network is still live and must
      // survive the sweep — the reason this cannot be an age heuristic.
      state = syncReducer(state, {
        type: 'UPLOAD_PROGRESS',
        key: 'att-waiting',
        progress: 40,
        status: 'waiting_network'
      })
      state = syncReducer(state, {
        type: 'UPLOAD_PROGRESS',
        key: 'att-dead',
        progress: 40,
        status: 'failed'
      })

      state = syncReducer(state, {
        type: 'PRUNE_STALE',
        now: Date.now() + SYNC_PROGRESS_RETENTION_MS
      })

      expect(state.uploadProgress).toEqual({
        'att-waiting': { progress: 40, status: 'waiting_network' }
      })
    })

    it('#then drops a download that reported completed below 100%', () => {
      let state = syncReducer(initialState, downloadEvent('dl-x', 60))
      state = syncReducer(state, {
        type: 'DOWNLOAD_PROGRESS',
        key: 'dl-x',
        progress: 60,
        status: 'completed'
      })

      state = syncReducer(state, {
        type: 'PRUNE_STALE',
        now: Date.now() + SYNC_PROGRESS_RETENTION_MS
      })

      expect(state.downloadProgress).toBeNull()
    })

    it('#then keeps a just-finished entry and returns the same state object', () => {
      const state = syncReducer(initialState, uploadEvent('att-done', 100))
      const swept = syncReducer(state, { type: 'PRUNE_STALE', now: Date.now() })

      expect(Object.keys(swept.uploadProgress ?? {})).toEqual(['att-done'])
      expect(swept).toBe(state)
    })
  })
})

// #2866: the popover offers "Sign in again" only for this category, so the
// category must survive into state and leave with the error.
describe('syncReducer error category', () => {
  it('keeps the category of a status error and drops it with the error', () => {
    const errored = syncReducer(initialState, {
      type: 'STATUS_CHANGED',
      status: 'error',
      pendingCount: 2,
      error: 'keys missing',
      errorCategory: 'device_keys_missing'
    })
    expect(errored.errorCategory).toBe('device_keys_missing')

    expect(syncReducer(errored, { type: 'CLEAR_ERROR' }).errorCategory).toBeNull()
    expect(
      syncReducer(errored, { type: 'STATUS_CHANGED', status: 'idle', pendingCount: 0 })
        .errorCategory
    ).toBeNull()
  })
})

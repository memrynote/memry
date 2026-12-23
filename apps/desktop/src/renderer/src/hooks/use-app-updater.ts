import { useCallback, useSyncExternalStore } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import type { AppUpdateState } from '@memry/contracts/ipc-updater'
import { getI18n } from 'react-i18next'
import { createLogger } from '@/lib/logger'
import { commands, events } from '../../../generated/bindings'
import {
  DEMO_RELEASE_NOTES,
  DEMO_RELEASE_NOTES_HTML
} from '@/components/updater/demo-release-notes'

const DEFAULT_STATE: AppUpdateState = {
  currentVersion: '0.0.0',
  status: 'unavailable',
  updateSupported: false,
  availableVersion: null,
  releaseName: null,
  releaseDate: null,
  releaseNotes: null,
  releaseNotesHtml: null,
  downloadProgressPercent: null,
  lastCheckedAt: null,
  error: null,
  autoDownloadEnabled: false,
  autoCheckEnabled: true
}

interface UseAppUpdaterResult {
  state: AppUpdateState
  isLoading: boolean
  error: string | null
  checkForUpdates: () => Promise<AppUpdateState>
  downloadUpdate: () => Promise<AppUpdateState>
  quitAndInstall: () => Promise<void>
  skipVersion: (version: string) => Promise<AppUpdateState>
  setAutoDownload: (enabled: boolean) => Promise<AppUpdateState>
  setAutoCheck: (enabled: boolean) => Promise<AppUpdateState>
}

interface AppUpdaterSnapshot {
  state: AppUpdateState
  isLoading: boolean
  error: string | null
}

/**
 * One renderer-wide updater store. Every consumer used to keep its own state, fire
 * its own `getState()` on mount and register its own state-changed listener — so a download-progress broadcast (several per second) fanned out into
 * one setState per consumer, one of which sits at the App root and re-rendered the
 * whole tree. Now a single subscription feeds a shared snapshot, and consumers that
 * only need a slice (see `useAppUpdaterSelector`) stay put while the percent moves.
 *
 * Nothing is cached beyond "the last state main broadcast": main pushes on every
 * transition (check, no-update, available, each progress tick, downloaded, error,
 * pref change), and the store re-reads `getState()` whenever it goes from zero
 * consumers back to one — so a "no update available" result can never stick.
 */
let snapshot: AppUpdaterSnapshot = {
  state: DEFAULT_STATE,
  isLoading: true,
  error: null
}

const subscriptionLog = createLogger('AppUpdater')
const listeners = new Set<() => void>()
let unsubscribeFromMain: (() => void) | null = null

/**
 * The last state main actually broadcast, kept apart from the published snapshot so
 * the dev override below can be lifted without a round-trip to main. In production
 * this is always identical to `snapshot.state`.
 */
let baseState: AppUpdateState = DEFAULT_STATE
let devOverride: Partial<AppUpdateState> | null = null

function withOverride(state: AppUpdateState): AppUpdateState {
  return devOverride ? { ...state, ...devOverride } : state
}

function emit(next: AppUpdaterSnapshot): void {
  snapshot = next
  for (const listener of listeners) listener()
}

/** A fresh state from main clears any previously surfaced error. */
function publishState(state: AppUpdateState): void {
  baseState = state
  emit({ state: withOverride(state), isLoading: false, error: null })
}

// State events own the snapshot. A reply still goes to its caller, but must not
// replace a state that arrived while the command was in flight.
async function invokeWithSnapshot(invoke: () => Promise<AppUpdateState>): Promise<AppUpdateState> {
  const before = baseState
  const reply = await invoke()
  if (baseState === before) publishState(reply)
  return reply
}

function publishError(message: string): void {
  emit({ ...snapshot, isLoading: false, error: message })
}

function getSnapshot(): AppUpdaterSnapshot {
  return snapshot
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  if (listeners.size === 1) {
    // The first read waits for the listener, so no change falls between the two, and a read
    // answered after a broadcast is older than it and dropped.
    let active = true
    let heard = false
    const registered = events.updaterStateChangedEvent.listen(({ payload }) => {
      if (!active) return
      heard = true
      publishState(payload)
    })
    unsubscribeFromMain = () => {
      active = false
      void registered.then((unlisten) => unlisten()).catch(() => undefined)
    }
    void registered
      .catch((err: unknown) => subscriptionLog.warn('updater state subscription failed', err))
      .then(() => commands.updaterGetState())
      .then((state) => {
        if (active && !heard) publishState(state)
      })
      .catch((err: unknown) => {
        publishError(
          extractErrorMessage(
            err,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadUpdaterState')
          )
        )
      })
  }

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      unsubscribeFromMain?.()
      unsubscribeFromMain = null
      baseState = DEFAULT_STATE
      snapshot = { state: withOverride(DEFAULT_STATE), isLoading: true, error: null }
    }
  }
}

/**
 * Dev-only console harness. `updater.ts` bails out when `!app.isPackaged` and
 * `isUpdateSupported()` is `app.isPackaged`, so under `pnpm dev` the renderer only
 * ever receives `updateSupported: false` and every update surface stays hidden.
 * Without this there is nothing to look at while building them.
 *
 * The override is merged over main's state before it reaches subscribers, so
 * `useAppUpdater` and `useAppUpdaterSelector` see the same thing and every mounted
 * surface moves at once. The whole block sits behind `import.meta.env.DEV` and is
 * stripped from production bundles.
 */
const UPDATE_PRESET_NAMES = [
  'available',
  'downloading',
  'ready',
  'installing',
  'failed',
  'reset'
] as const

export type UpdatePresetName = (typeof UPDATE_PRESET_NAMES)[number]

const DEMO_VERSION = '2026.999.9'

// oxlint-disable-next-line typescript/consistent-return -- exhaustive switch over a closed union with no default; falls through to undefined only for off-type input, kept to preserve that
export function buildUpdatePreset(
  preset: UpdatePresetName,
  current: string,
  opts: { percent?: number } = {}
): Partial<AppUpdateState> | null {
  if (preset === 'reset') return null

  const base: Partial<AppUpdateState> = {
    updateSupported: true,
    currentVersion: current,
    availableVersion: DEMO_VERSION,
    releaseName: `MemryNote ${DEMO_VERSION}`,
    releaseDate: new Date().toISOString(),
    releaseNotes: DEMO_RELEASE_NOTES,
    releaseNotesHtml: DEMO_RELEASE_NOTES_HTML,
    downloadProgressPercent: null,
    error: null,
    installFailed: null,
    // `available` and `downloading` are hidden by the presentation model while
    // auto-download is on, so the presets must turn it off or they show nothing.
    autoDownloadEnabled: false,
    autoCheckEnabled: true
  }

  switch (preset) {
    case 'available':
      return { ...base, status: 'available' }
    case 'downloading':
      return {
        ...base,
        status: 'downloading',
        downloadProgressPercent: opts.percent ?? 37
      }
    case 'ready':
      return { ...base, status: 'downloaded' }
    case 'installing':
      return { ...base, status: 'installing' }
    case 'failed':
      return {
        ...base,
        status: 'error',
        error:
          'ENOENT: no such file or directory, rename\n  /Applications/MemryNote.app/Contents/Frameworks/update.pending',
        installFailed: { version: DEMO_VERSION }
      }
  }
}

if (import.meta.env.DEV) {
  const log = createLogger('Dev:UpdateHarness')

  const apply = (preset: string, opts: { percent?: number } = {}): void => {
    if (!(UPDATE_PRESET_NAMES as readonly string[]).includes(preset)) {
      log.warn(`unknown preset "${preset}" — try one of ${UPDATE_PRESET_NAMES.join(', ')}`)
      return
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- preset was checked against UPDATE_PRESET_NAMES on the line above
    devOverride = buildUpdatePreset(preset as UpdatePresetName, baseState.currentVersion, opts)
    emit({ ...snapshot, state: withOverride(baseState) })
    log.info(`update preset "${preset}" applied`)
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- dev-only window.memryUpdate hook is installed by this module, absent from the Window type
  const win = window as unknown as {
    memryUpdate?: (preset: string, opts?: { percent?: number }) => void
  }
  win.memryUpdate = apply
  log.info(
    `dev helper ready — run memryUpdate('<preset>') in the console. Presets: ${UPDATE_PRESET_NAMES.join(', ')}`
  )
}

/**
 * Subscribe to a slice of the shared updater state. Re-renders only when the
 * selected value changes by `Object.is`, so a consumer that reads (say) the
 * install flag is untouched by download-progress ticks. Selectors must return a
 * primitive or an already-stable reference.
 */
export function useAppUpdaterSelector<T>(selector: (state: AppUpdateState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(snapshot.state))
}

export function useAppUpdater(): UseAppUpdaterResult {
  const { state, isLoading, error } = useSyncExternalStore(subscribe, getSnapshot)

  const checkForUpdates = useCallback(async (): Promise<AppUpdateState> => {
    try {
      return await invokeWithSnapshot(() => commands.updaterCheckForUpdates())
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToCheckForUpdates')
      )
      publishError(message)
      throw new Error(message, { cause: err })
    }
  }, [])

  const downloadUpdate = useCallback(async (): Promise<AppUpdateState> => {
    try {
      return await invokeWithSnapshot(() => commands.updaterDownloadUpdate())
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToDownloadUpdate')
      )
      publishError(message)
      throw new Error(message, { cause: err })
    }
  }, [])

  const quitAndInstall = useCallback(async (): Promise<void> => {
    try {
      await commands.updaterQuitAndInstall()
      // Install returns no state of its own; just drop any error the UI is showing.
      emit({ ...snapshot, error: null })
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToInstallUpdate')
      )
      publishError(message)
      throw new Error(message, { cause: err })
    }
  }, [])

  const skipVersion = useCallback(async (version: string): Promise<AppUpdateState> => {
    try {
      return await invokeWithSnapshot(() => commands.updaterSkipVersion(version))
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToCheckForUpdates')
      )
      publishError(message)
      throw new Error(message, { cause: err })
    }
  }, [])

  const setAutoDownload = useCallback(async (enabled: boolean): Promise<AppUpdateState> => {
    try {
      return await invokeWithSnapshot(() => commands.updaterSetAutoDownload(enabled))
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToCheckForUpdates')
      )
      publishError(message)
      throw new Error(message, { cause: err })
    }
  }, [])

  const setAutoCheck = useCallback(async (enabled: boolean): Promise<AppUpdateState> => {
    try {
      return await invokeWithSnapshot(() => commands.updaterSetAutoCheck(enabled))
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToCheckForUpdates')
      )
      publishError(message)
      throw new Error(message, { cause: err })
    }
  }, [])

  return {
    state,
    isLoading,
    error,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
    skipVersion,
    setAutoDownload,
    setAutoCheck
  }
}

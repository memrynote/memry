import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { useEditorSettings } from '@/hooks/use-editor-settings'
import { useTaskPreferences } from '@/hooks/use-task-preferences'
import { useNoteEditorSettings } from '@/hooks/use-note-editor-settings'
import { useVault } from '@/hooks/use-vault'
import { getVaultReadSnapshot, getVaultStoreCount } from '@/hooks/use-vault-store'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import {
  beginVaultSwitch,
  endVaultSwitch,
  holdVaultReveal,
  resetVaultSwitchState
} from '@/lib/vault-switch-state'
import { commands, events, type Value } from '../../../generated/bindings'

let revision = 0

function makeStatus(path: string | null, isOpen = path !== null) {
  return {
    isOpen,
    path,
    isIndexing: false,
    indexProgress: 100,
    error: null,
    revision: ++revision
  }
}

const baseConfig = {
  journalFolder: 'Journal',
  excludePatterns: [],
  journalDateFormat: 'YYYY-MM-DD',
  defaultNoteFolder: '',
  attachmentsFolder: 'attachments',
  journalShowInSidebar: false
}

function emitVaultStatus(path: string | null, isOpen = path !== null): void {
  const payload = makeStatus(path, isOpen)
  for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
    notify({ event: 'vault-status-changed-event', id: 1, payload })
  }
}

function emitSettingsChanged(key: string, fields: string[]): void {
  for (const [notify] of vi.mocked(events.settingsChangedEvent.listen).mock.calls) {
    notify({ event: 'settings-changed-event', id: 1, payload: { key, fields } })
  }
}

function EditorConsumer({ index }: { index: number }) {
  const { settings } = useEditorSettings()
  return <div data-testid={`editor-${index}`}>{settings.width}</div>
}

function TaskPrefsConsumer({ index }: { index: number }) {
  const { settings } = useTaskPreferences()
  return <div data-testid={`tasks-${index}`}>{String(settings.nestedSubtasks)}</div>
}

function NoteEditorConsumer({ index }: { index: number }) {
  const { settings } = useNoteEditorSettings()
  return <div data-testid={`note-editor-${index}`}>{settings.toolbarMode}</div>
}

function VaultConsumer({ index }: { index: number }) {
  const { vaultPath, config, isOpen } = useVault()
  return (
    <div data-testid={`vault-${index}`}>
      {String(isOpen)}|{vaultPath ?? 'none'}|{config?.journalFolder ?? 'none'}
    </div>
  )
}

describe('Shared settings and vault hooks deduplication & invalidation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue(makeStatus('/vault-a'))
    vi.mocked(commands.vaultGetConfig).mockResolvedValue(baseConfig)
    vi.mocked(commands.settingsGetGroup).mockImplementation(async (group): Promise<Value> => {
      if (group === 'editor') return { width: 'wide', toolbarMode: 'sticky', spellCheck: true }
      if (group === 'tasks') return { nestedSubtasks: true }
      if (group === 'noteEditor') return { toolbarMode: 'sticky' }
      return {}
    })
  })

  it('deduplicates 30 useEditorSettings + 15 useTaskPreferences + 10 useNoteEditorSettings mounts into 1 IPC per group and updates live', async () => {
    render(
      <VaultScopeProvider vaultPath="/vault-a">
        {Array.from({ length: 30 }, (_, i) => (
          <EditorConsumer key={`e-${i}`} index={i} />
        ))}
        {Array.from({ length: 15 }, (_, i) => (
          <TaskPrefsConsumer key={`t-${i}`} index={i} />
        ))}
        {Array.from({ length: 10 }, (_, i) => (
          <NoteEditorConsumer key={`n-${i}`} index={i} />
        ))}
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('editor-0')).toHaveTextContent('wide')
      expect(screen.getByTestId('editor-29')).toHaveTextContent('wide')
      expect(screen.getByTestId('tasks-0')).toHaveTextContent('true')
      expect(screen.getByTestId('tasks-14')).toHaveTextContent('true')
      expect(screen.getByTestId('note-editor-0')).toHaveTextContent('sticky')
      expect(screen.getByTestId('note-editor-9')).toHaveTextContent('sticky')
    })

    const calls = vi.mocked(commands.settingsGetGroup).mock.calls.map(([g]) => g)
    expect(calls.filter((g) => g === 'editor')).toHaveLength(1)
    expect(calls.filter((g) => g === 'tasks')).toHaveLength(1)
    expect(calls.filter((g) => g === 'noteEditor')).toHaveLength(1)

    // Live settings:changed event updates all 30 editor consumers.
    vi.mocked(commands.settingsGetGroup).mockResolvedValue({ width: 'full' })
    await act(async () => {
      emitSettingsChanged('editor', ['width'])
    })

    await waitFor(() => {
      expect(screen.getByTestId('editor-0')).toHaveTextContent('full')
      expect(screen.getByTestId('editor-29')).toHaveTextContent('full')
    })
  })

  it('deduplicates 19 mounted useVault consumers (unscoped + scoped) into 1 vault_get_status + 1 vault_get_config and updates cleanly on vault switch', async () => {
    render(
      <>
        {Array.from({ length: 4 }, (_, i) => (
          <VaultConsumer key={`u-${i}`} index={i} />
        ))}
        <VaultScopeProvider vaultPath="/vault-a">
          {Array.from({ length: 15 }, (_, i) => (
            <VaultConsumer key={`s-${i}`} index={i + 4} />
          ))}
        </VaultScopeProvider>
      </>
    )

    await waitFor(() => {
      expect(screen.getByTestId('vault-0')).toHaveTextContent('true|/vault-a|Journal')
      expect(screen.getByTestId('vault-18')).toHaveTextContent('true|/vault-a|Journal')
    })

    expect(commands.vaultGetStatus).toHaveBeenCalledTimes(1)
    expect(commands.vaultGetConfig).toHaveBeenCalledTimes(1)

    // Switch to vault-b: unscoped consumers switch cleanly and reload config once,
    // while scoped /vault-a consumers stay isolated on /vault-a.
    vi.mocked(commands.vaultGetConfig).mockResolvedValueOnce({
      ...baseConfig,
      journalFolder: 'DailyB'
    })
    await act(async () => {
      emitVaultStatus('/vault-b', true)
    })

    await waitFor(() => {
      expect(screen.getByTestId('vault-0')).toHaveTextContent('true|/vault-b|DailyB')
      expect(screen.getByTestId('vault-3')).toHaveTextContent('true|/vault-b|DailyB')
    })
    expect(screen.getByTestId('vault-4')).toHaveTextContent('true|/vault-a|Journal')
    expect(commands.vaultGetConfig).toHaveBeenCalledTimes(2)
  })

  it('never lets an outgoing scoped VaultScopeStore overwrite global vault-status-cache on switch flush and evicts unmounted scoped stores', async () => {
    resetVaultSwitchState()

    // Pure snapshot read before mount must not mutate the stores registry.
    const snap1 = getVaultReadSnapshot('/vault-a')
    const snap2 = getVaultReadSnapshot('/vault-a')
    expect(snap1).toBe(snap2)
    expect(getVaultStoreCount()).toBe(0)

    function Shell({ showVaultA }: { showVaultA: boolean }) {
      return (
        <>
          <VaultConsumer index={0} />
          {showVaultA && (
            <VaultScopeProvider vaultPath="/vault-a">
              <VaultConsumer index={1} />
            </VaultScopeProvider>
          )}
        </>
      )
    }

    const { rerender } = render(<Shell showVaultA />)
    await waitFor(() => {
      expect(screen.getByTestId('vault-0')).toHaveTextContent('true|/vault-a|Journal')
      expect(screen.getByTestId('vault-1')).toHaveTextContent('true|/vault-a|Journal')
    })
    expect(getCachedVaultStatus()?.path).toBe('/vault-a')
    expect(getVaultStoreCount()).toBe(2)

    // Switch /vault-a -> /vault-b while both unscoped and scoped /vault-a are mounted,
    // including a pager reveal hold that flushes all stores on release.
    let releaseReveal: () => void = () => {}
    vi.mocked(commands.vaultGetConfig).mockResolvedValueOnce({
      ...baseConfig,
      journalFolder: 'DailyB'
    })

    act(() => {
      releaseReveal = holdVaultReveal()
      beginVaultSwitch({ path: '/vault-b', name: 'Vault B' }, 'next')
    })
    act(() => emitVaultStatus(null, false))
    act(() => emitVaultStatus('/vault-b', true))
    act(() => {
      endVaultSwitch(true)
      releaseReveal()
    })

    await waitFor(() => {
      expect(screen.getByTestId('vault-0')).toHaveTextContent('true|/vault-b|DailyB')
    })
    // Global cache MUST point to /vault-b, never reverted to /vault-a by the scoped store.
    expect(getCachedVaultStatus()?.path).toBe('/vault-b')
    expect(screen.getByTestId('vault-1')).toHaveTextContent('true|/vault-a|Journal')

    // Unmounting the outgoing scoped workspace evicts its scoped store even while App's unscoped store stays mounted.
    rerender(<Shell showVaultA={false} />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(getVaultStoreCount()).toBe(1)
  })

  it('does not block initial load when status listener never goes live, and catches up if it goes live after initial read', async () => {
    let resolveListen: ((unlisten: () => void) => void) | null = null
    vi.mocked(events.vaultStatusChangedEvent.listen).mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolveListen = resolve
        })
    )
    vi.mocked(commands.vaultGetStatus)
      .mockResolvedValueOnce(makeStatus(null, false))
      .mockResolvedValueOnce(makeStatus('/vault-after-gap', true))

    render(<VaultConsumer index={0} />)

    // Initial load settles immediately even though `listen()` has not resolved yet.
    await waitFor(() => {
      expect(screen.getByTestId('vault-0')).toHaveTextContent('false|none|Journal')
    })
    expect(commands.vaultGetStatus).toHaveBeenCalledTimes(1)

    // Once `listen()` finally goes live, a single catch-up read picks up the missed transition.
    await act(async () => {
      resolveListen?.(() => {})
    })
    await waitFor(() => {
      expect(screen.getByTestId('vault-0')).toHaveTextContent('true|/vault-after-gap|Journal')
    })
    expect(commands.vaultGetStatus).toHaveBeenCalledTimes(2)
  })
})

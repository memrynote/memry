import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { useEditorSettings } from '@/hooks/use-editor-settings'
import { useTaskPreferences } from '@/hooks/use-task-preferences'
import { useNoteEditorSettings } from '@/hooks/use-note-editor-settings'
import { useVault } from '@/hooks/use-vault'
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
})

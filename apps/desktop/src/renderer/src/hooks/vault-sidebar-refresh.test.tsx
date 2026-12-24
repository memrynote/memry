import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { commands, events, type FolderView, type VaultConfig } from '../../../generated/bindings'
import { JournalSettings } from '@/pages/settings/journal-section'
import { useNoteTreeData } from './use-note-tree-data'
import { useVault } from './use-vault'
import { useVaultConfig, vaultConfigKey } from './use-vault-config'

vi.mock('@/hooks/use-journal-settings', () => ({
  useJournalSettings: () => ({ settings: { weekdayTemplates: {} }, isLoading: false })
}))
vi.mock('@/hooks/use-templates', () => ({ useTemplates: () => ({ templates: [] }) }))
vi.mock('@/hooks/use-calendar-preferences', () => ({ useWeekStartsOn: () => 1 }))
vi.mock('@/services/templates-service', () => ({
  templatesService: { list: async () => ({ templates: [] }) }
}))

let revision = 0
let status = {
  revision: 0,
  isOpen: true,
  path: '/a',
  isIndexing: false,
  indexProgress: 0,
  error: null
}
const hidden: VaultConfig = {
  journalFolder: 'Daily',
  journalDateFormat: 'YYYY-MM-DD',
  journalShowInSidebar: false,
  excludePatterns: [],
  defaultNoteFolder: '',
  attachmentsFolder: 'attachments'
}
const shown = { ...hidden, journalShowInSidebar: true }
const notes = { path: 'Notes', icon: null, iconColor: null }
const daily = { path: 'Daily', icon: null, iconColor: null }

beforeEach(() => {
  vi.clearAllMocks()
  status = { ...status, revision: ++revision }
  vi.mocked(commands.vaultGetStatus).mockResolvedValue(status)
  vi.mocked(commands.vaultGetConfig).mockResolvedValue(hidden)
  vi.mocked(commands.vaultSelect).mockResolvedValue({
    success: true,
    vault: { path: '/a', name: 'A', noteCount: 0, taskCount: 0, lastOpened: '', isDefault: false }
  })
})
afterEach(() => vi.restoreAllMocks())

function publish(config: VaultConfig) {
  for (const [listener] of vi.mocked(events.vaultConfigChangedEvent.listen).mock.calls)
    listener({ event: 'vault-config-changed-event', id: 1, payload: config })
}

function readers() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const picker = renderHook(() => useVault())
  const journal = renderHook(() => useVaultConfig(), { wrapper })
  const sidebar = renderHook(() => useNoteTreeData(), { wrapper })
  return { client, picker: picker.result, journal: journal.result, sidebar: sidebar.result }
}

it('replaces both readers and their in-flight reads when Open Vault selects A over A', async () => {
  const oldConfig = Promise.withResolvers<VaultConfig>()
  const oldFolders = Promise.withResolvers<FolderView[]>()
  const folders = vi.spyOn(commands, 'notesGetFolders').mockReturnValue(oldFolders.promise)
  const { client, picker, journal, sidebar } = readers()
  await waitFor(() => expect(journal.current).toEqual(hidden))
  await waitFor(() => expect(picker.current.vaultPath).toBe('/a'))
  expect(folders).toHaveBeenCalled()
  vi.mocked(commands.vaultGetConfig).mockReturnValueOnce(oldConfig.promise).mockResolvedValue(shown)
  const reading = client.refetchQueries({ queryKey: vaultConfigKey })
  folders.mockResolvedValue([notes, daily])

  await act(async () => {
    for (const [listener] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls)
      listener({ event: 'vault-status-changed-event', id: 1, payload: status })
    await picker.current.selectVault('/a')
    oldConfig.resolve(hidden)
    oldFolders.resolve([notes])
    await reading
  })
  expect(picker.current.config).toEqual(shown)
  await waitFor(() => expect(sidebar.current.folders.length).toBeGreaterThan(0))
  expect(journal.current).toEqual(shown)
  expect(sidebar.current.tree.folders.map((folder) => folder.path)).toContain('Daily')
})

it('drops a late first folder listing after a hide event removes the journal day', async () => {
  const first = Promise.withResolvers<FolderView[]>()
  vi.mocked(commands.vaultGetConfig).mockResolvedValue(shown)
  const folders = vi.spyOn(commands, 'notesGetFolders').mockReturnValue(first.promise)
  vi.spyOn(commands, 'notesList').mockImplementation(async ({ includeJournals }) => {
    const day = {
      id: 'day',
      path: 'Daily/2025-01-01.md',
      title: '2025-01-01',
      journalDate: '2025-01-01',
      created: 1,
      modified: 1,
      tags: [],
      wordCount: 0,
      emoji: null,
      iconColor: null,
      localOnly: false
    }
    return { notes: includeJournals ? [day] : [], total: includeJournals ? 1 : 0, hasMore: false }
  })
  const { sidebar } = readers()
  await waitFor(() => expect(sidebar.current.tree.folders[0]?.notes[0]?.id).toBe('day'))
  expect(sidebar.current.folders).toEqual([])
  folders.mockResolvedValue([notes])
  vi.mocked(commands.vaultGetConfig).mockResolvedValue(hidden)
  act(() => publish(hidden))
  await waitFor(() => expect(sidebar.current.notes).toHaveLength(0))
  await act(async () => first.resolve([notes, daily]))
  await waitFor(() => expect(sidebar.current.folders.length).toBeGreaterThan(0))
  expect(sidebar.current.tree.folders.map((folder) => folder.path)).toEqual(['Notes'])
})

it.each(['a newer event', 'a second open of A'])('ignores a save reply after %s', async (after) => {
  const reply = Promise.withResolvers<VaultConfig>()
  vi.mocked(commands.vaultUpdateConfig).mockReturnValueOnce(reply.promise)
  const editor = renderHook(() => useVault())
  const picker = renderHook(() => useVault())
  await waitFor(() => expect(editor.result.current.config).toEqual(hidden))
  const saving = editor.result.current.updateConfig({ journalShowInSidebar: true })
  act(() => publish(shown))
  expect(editor.result.current.config).toEqual(shown)
  await act(async () => {
    if (after === 'a newer event') publish(hidden)
    else await picker.result.current.selectVault('/a')
    reply.resolve(shown)
    await saving
  })
  expect(editor.result.current.config).toEqual(hidden)
})

it('does not apply a late save from A after a status event opens B', async () => {
  const reply = Promise.withResolvers<VaultConfig>()
  vi.mocked(commands.vaultUpdateConfig).mockReturnValueOnce(reply.promise)
  const { result } = renderHook(() => useVault())
  await waitFor(() => expect(result.current.config).toEqual(hidden))
  const saving = result.current.updateConfig({ journalShowInSidebar: true })
  const other = { ...hidden, journalFolder: 'Diary' }
  vi.mocked(commands.vaultGetConfig).mockResolvedValue(other)
  await act(async () => {
    for (const [listener] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
      listener({
        event: 'vault-status-changed-event',
        id: 1,
        payload: { ...status, revision: ++revision, path: '/b' }
      })
    }
    reply.resolve(shown)
    await saving
  })
  expect(result.current.vaultPath).toBe('/b')
  expect(result.current.config).toEqual(other)
})

it('keeps initial status when config changes before the subscription status read returns', async () => {
  const registered = Promise.withResolvers<typeof status>()
  const initial = Promise.withResolvers<VaultConfig>()
  vi.mocked(commands.vaultGetStatus)
    .mockResolvedValueOnce(status)
    .mockReturnValue(registered.promise)
  vi.mocked(commands.vaultGetConfig).mockReturnValueOnce(initial.promise)
  const { result } = renderHook(() => useVault())
  await act(async () => {
    publish(shown)
    initial.resolve(hidden)
  })
  expect(result.current.config).toEqual(shown)
  expect(result.current.vaultPath).toBe('/a')
  await act(async () => registered.resolve(status))
})

it.each([
  ['journalFolder', 'Daily', 'Diary'],
  ['journalDateFormat', 'YYYY-MM-DD', 'YYYY_MM_DD']
])(
  'keeps the %s draft through a visibility event and saves it on blur',
  async (field, saved, draft) => {
    vi.mocked(commands.vaultUpdateConfig).mockResolvedValueOnce({ ...shown, [field]: draft })
    render(<JournalSettings />)
    const input = await screen.findByDisplayValue(saved)
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: draft } })
    act(() => publish(shown))
    expect(input).toHaveValue(draft)
    fireEvent.blur(input)
    await waitFor(() => expect(commands.vaultUpdateConfig).toHaveBeenCalledWith({ [field]: draft }))
  }
)

it('updates defaultNoteFolder and attachmentsFolder when onVaultConfigChanged fires', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const picker = renderHook(() => useVault())
  const config = renderHook(() => useVaultConfig(), { wrapper })
  await waitFor(() => expect(config.result.current).toEqual(hidden))
  await waitFor(() => expect(picker.result.current.config).toEqual(hidden))
  const updated: VaultConfig = {
    ...hidden,
    defaultNoteFolder: 'inbox',
    attachmentsFolder: 'assets'
  }
  act(() => publish(updated))
  await waitFor(() => expect(config.result.current?.defaultNoteFolder).toBe('inbox'))
  expect(config.result.current?.attachmentsFolder).toBe('assets')
  expect(picker.result.current.config).toEqual(updated)
})

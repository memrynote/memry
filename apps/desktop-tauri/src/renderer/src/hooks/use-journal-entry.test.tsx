import { act, renderHook, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  cleanupHookTestEnvironment,
  createMockJournalEntry,
  createTestQueryClient,
  setupHookTestEnvironment
} from '@tests/utils/hook-test-wrapper'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { APP_QUERY_DEFAULT_OPTIONS } from '@/lib/query-client-options'
import { flushAllPendingSaves } from '@/lib/save-registry'
import { setCachedVaultStatus } from '@/lib/vault-status-cache'
import { beginVaultSwitch, endVaultSwitch } from '@/lib/vault-switch-state'
import {
  VaultWorkspaceLifecycleContext,
  createVaultWorkspaceLifecycle,
  type VaultWorkspaceLifecycle
} from '@/lib/vault-workspace-lifecycle'
import type { JournalEntry } from '../../../preload/index.d'
import { useJournalEntry } from './use-journal-entry'

const templates = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/services/templates-service', () => ({ getTemplate: templates.get }))
vi.mock('react-i18next', () => ({
  getI18n: () => ({
    language: 'en-US',
    getFixedT: () => (key: string) => key
  }),
  useTranslation: () => ({ t: (key: string) => key })
}))

const { logWarn } = vi.hoisted(() => ({ logWarn: vi.fn() }))
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: logWarn,
    info: vi.fn()
  })
}))

describe('useJournalEntry dedicated hook', () => {
  let queryClient: QueryClient

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-10T08:30:00.000Z'))
    queryClient = createTestQueryClient()
    setupHookTestEnvironment()
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(
      createMockJournalEntry({ date: '2026-05-10', content: 'Existing' })
    )
    // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
    ;(window.api.journal.updateEntry as ReturnType<typeof vi.fn>).mockImplementation((input) =>
      Promise.resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
    )
    ;(window.api.journal.deleteEntry as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true
    })
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('seeds a missing entry from the default template and applies date tokens', async () => {
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    ;(window.api.settings.getJournalSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      defaultTemplate: 'daily',
      showSchedule: true,
      showTasks: true,
      showAIConnections: true,
      showStatsFooter: false
    })
    templates.get.mockResolvedValue({
      id: 'daily',
      name: 'Daily',
      isBuiltIn: false,
      tags: ['daily'],
      properties: [{ name: 'mood', type: 'text', value: 'focused' }],
      content: '# {{title}}\n{{date:YYYY/MM/DD}}\n{{date}}\n{{time}}\n{{day-of-week}}',
      createdAt: '2026-05-01T00:00:00.000Z',
      modifiedAt: '2026-05-01T00:00:00.000Z'
    })
    ;(window.api.journal.createEntry as ReturnType<typeof vi.fn>).mockResolvedValue(
      createMockJournalEntry({ date: '2026-05-10', content: 'created' })
    )

    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })

    await waitFor(() => expect(window.api.journal.createEntry).toHaveBeenCalled())
    expect(window.api.journal.createEntry).toHaveBeenCalledWith({
      date: '2026-05-10',
      content: expect.stringContaining('2026/05/10'),
      tags: ['daily'],
      properties: { mood: 'focused' }
    })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
  })

  it("shows a template seed the create refuses as the day's save error", async () => {
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    ;(window.api.settings.getJournalSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      defaultTemplate: 'daily',
      showSchedule: true,
      showTasks: true,
      showAIConnections: true,
      showStatsFooter: false
    })
    templates.get.mockResolvedValue({
      id: 'daily',
      name: 'Daily',
      isBuiltIn: false,
      tags: [],
      properties: [],
      content: '# {{title}}',
      createdAt: '2026-05-01T00:00:00.000Z',
      modifiedAt: '2026-05-01T00:00:00.000Z'
    })
    const refusal = "Journal days can't be created while the vault settings file can't be read."
    ;(window.api.journal.createEntry as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error(refusal)
    )

    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })

    await waitFor(() => expect(result.current.saveError).toBe(refusal))
  })

  it("keeps a template read that fails out of the day's save error: nothing was saved", async () => {
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    ;(window.api.settings.getJournalSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      defaultTemplate: 'daily',
      showSchedule: true,
      showTasks: true,
      showAIConnections: true,
      showStatsFooter: false
    })
    templates.get.mockRejectedValue(new Error('template store unavailable'))

    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })

    await waitFor(() => expect(templates.get).toHaveBeenCalled())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(window.api.journal.createEntry).not.toHaveBeenCalled()
    expect(result.current.saveError).toBeNull()
  })

  describe('a template seed whose day changes before the create replies (#6756)', () => {
    const deferred = <T,>() => {
      let resolve: (value: T) => void = () => {}
      const promise = new Promise<T>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }

    beforeEach(() => {
      ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(null)
      ;(window.api.settings.getJournalSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
        defaultTemplate: 'daily'
      })
      templates.get.mockResolvedValue({
        id: 'daily',
        name: 'Daily',
        isBuiltIn: false,
        tags: [],
        properties: [],
        content: '# {{title}}',
        createdAt: '2026-05-01T00:00:00.000Z',
        modifiedAt: '2026-05-01T00:00:00.000Z'
      })
    })

    it('shows the day once created when its created event lands before the create reply', async () => {
      let created: ((event: { date: string; entry: JournalEntry }) => void) | null = null
      ;(window.api.onJournalEntryCreated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
        created = cb
        return vi.fn()
      })
      const reply = deferred<JournalEntry>()
      ;(window.api.journal.createEntry as ReturnType<typeof vi.fn>).mockReturnValue(reply.promise)

      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(window.api.journal.createEntry).toHaveBeenCalled())
      expect(result.current.isLoading).toBe(true)

      const day = createMockJournalEntry({ date: '2026-05-10', content: '# 2026-05-10' })
      ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(day)
      act(() => {
        created?.({ date: '2026-05-10', entry: day })
      })
      await act(async () => {
        reply.resolve(day)
        await reply.promise
      })

      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
      expect(result.current.isLoading).toBe(false)
      expect(result.current.entry).toEqual(day)
    })

    it("keeps the open day's seed spinner until its own create replies, not another day's", async () => {
      const replies = new Map([
        ['2026-05-10', deferred<JournalEntry>()],
        ['2026-05-11', deferred<JournalEntry>()]
      ])
      const stored = new Map<string, JournalEntry>()
      vi.mocked(window.api.journal.getEntry).mockImplementation((date) =>
        Promise.resolve(stored.get(date) ?? null)
      )
      vi.mocked(window.api.journal.createEntry).mockImplementation(
        (input) => replies.get(input.date)?.promise ?? Promise.reject(new Error(input.date))
      )

      const { result, rerender } = renderHook(({ date }) => useJournalEntry(date), {
        wrapper,
        initialProps: { date: '2026-05-10' }
      })
      await waitFor(() =>
        expect(window.api.journal.createEntry).toHaveBeenCalledWith(
          expect.objectContaining({ date: '2026-05-10' })
        )
      )

      rerender({ date: '2026-05-11' })
      await waitFor(() =>
        expect(window.api.journal.createEntry).toHaveBeenCalledWith(
          expect.objectContaining({ date: '2026-05-11' })
        )
      )

      const first = createMockJournalEntry({ date: '2026-05-10', content: 'first' })
      stored.set('2026-05-10', first)
      await act(async () => {
        replies.get('2026-05-10')?.resolve(first)
        await replies.get('2026-05-10')?.promise
      })
      expect(result.current.isLoading).toBe(true)
      expect(result.current.loadedForDate).toBeNull()

      const second = createMockJournalEntry({ date: '2026-05-11', content: 'second' })
      stored.set('2026-05-11', second)
      await act(async () => {
        replies.get('2026-05-11')?.resolve(second)
        await replies.get('2026-05-11')?.promise
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-11'))
      expect(result.current.entry).toEqual(second)
    })

    it('shows a day that has an entry while a seed of the day left is still in flight', async () => {
      vi.mocked(window.api.journal.getEntry).mockImplementation((date) =>
        Promise.resolve(
          date === '2026-05-11' ? createMockJournalEntry({ date, content: 'kept' }) : null
        )
      )
      const reply = deferred<JournalEntry>()
      ;(window.api.journal.createEntry as ReturnType<typeof vi.fn>).mockReturnValue(reply.promise)

      const { result, rerender } = renderHook(({ date }) => useJournalEntry(date), {
        wrapper,
        initialProps: { date: '2026-05-10' }
      })
      await waitFor(() => expect(window.api.journal.createEntry).toHaveBeenCalled())

      rerender({ date: '2026-05-11' })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-11'))

      await act(async () => {
        reply.resolve(createMockJournalEntry({ date: '2026-05-10', content: 'seeded' }))
        await reply.promise
      })
      expect(result.current.loadedForDate).toBe('2026-05-11')
    })
  })

  it('seeds {{random-line:Title}} with a line from the named note', async () => {
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    ;(window.api.settings.getJournalSettings as ReturnType<typeof vi.fn>).mockResolvedValue({
      defaultTemplate: 'daily'
    })
    templates.get.mockResolvedValue({
      id: 'daily',
      name: 'Daily',
      isBuiltIn: false,
      tags: [],
      properties: [],
      content: '> {{random-line:Affirmations}}',
      createdAt: '2026-05-01T00:00:00.000Z',
      modifiedAt: '2026-05-01T00:00:00.000Z'
    })
    window.api.notes.resolveByTitle = vi.fn().mockResolvedValue({ id: 'n1' })
    window.api.notes.get = vi.fn().mockResolvedValue({ content: '- I am calm' })
    ;(window.api.journal.createEntry as ReturnType<typeof vi.fn>).mockResolvedValue(
      createMockJournalEntry({ date: '2026-05-10', content: 'created' })
    )

    renderHook(() => useJournalEntry('2026-05-10'), { wrapper })

    await waitFor(() => expect(window.api.journal.createEntry).toHaveBeenCalled())
    expect(window.api.notes.resolveByTitle).toHaveBeenCalledWith('Affirmations')
    expect(window.api.journal.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ content: '> I am calm' })
    )
  })

  it('flushes pending changes across date changes, retry, reload, delete failure, and unmount', async () => {
    const { result, rerender, unmount } = renderHook(({ date }) => useJournalEntry(date), {
      wrapper,
      initialProps: { date: '2026-05-10' }
    })

    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

    act(() => {
      result.current.updateContent('Pending old date')
    })
    rerender({ date: '2026-05-11' })
    await waitFor(() =>
      expect(window.api.journal.updateEntry).toHaveBeenCalledWith({
        date: '2026-05-10',
        content: 'Pending old date'
      })
    )

    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-11'))
    ;(window.api.journal.updateEntry as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('ENOSPC write failed')
    )
    act(() => {
      result.current.updateContent('Will fail')
    })
    await act(async () => {
      await vi.runOnlyPendingTimersAsync()
    })
    await waitFor(() => expect(result.current.saveError).toBe('Unable to save: disk may be full'))
    // A flush whose save fails again reports it: the text is still only in memory.
    ;(window.api.journal.updateEntry as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('ENOSPC write failed')
    )
    let failed = 0
    await act(async () => {
      failed = await flushAllPendingSaves()
    })
    expect(failed).toBe(1)
    ;(window.api.journal.updateEntry as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      createMockJournalEntry({ date: '2026-05-11', content: 'Recovered' })
    )
    await act(async () => {
      await result.current.retrySave()
    })
    await waitFor(() => expect(result.current.saveError).toBeNull())

    act(() => {
      result.current.updateTags(['tagged'])
    })
    await waitFor(() =>
      expect(window.api.journal.updateEntry).toHaveBeenCalledWith({
        date: '2026-05-11',
        tags: ['tagged']
      })
    )

    act(() => {
      result.current.updateContent('Dirty before reload')
    })
    await act(async () => {
      await result.current.reload()
    })
    expect(window.api.journal.getEntry).toHaveBeenCalledWith('2026-05-11')

    act(() => {
      result.current.updateContent('Discard me')
    })
    await act(async () => {
      await result.current.forceReload()
    })
    expect(result.current.isDirty).toBe(false)
    ;(window.api.journal.deleteEntry as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('delete failed')
    )
    await act(async () => {
      expect(await result.current.deleteEntry()).toEqual({ success: false })
    })

    act(() => {
      result.current.updateContent('Save on unmount')
    })
    unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(window.api.journal.updateEntry).toHaveBeenCalledWith({
      date: '2026-05-11',
      content: 'Save on unmount'
    })
  })

  it('saves the body #tag changes made during a save, merged, on top of the tags-row list', async () => {
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    let finishFirstSave: () => void = () => {}
    ;(window.api.journal.updateEntry as ReturnType<typeof vi.fn>).mockImplementationOnce(
      // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
      (input) =>
        new Promise((resolve) => {
          finishFirstSave = () => resolve(createMockJournalEntry({ date: input.date }))
        })
    )

    act(() => result.current.updateTags(['row']))
    await waitFor(() => expect(window.api.journal.updateEntry).toHaveBeenCalledTimes(1))
    act(() => result.current.updateInlineTags({ add: ['car', 'bike'], remove: [] }))
    act(() => result.current.updateInlineTags({ add: [], remove: ['bike', 'old'] }))
    await act(async () => finishFirstSave())
    await waitFor(() => expect(result.current.isSaving).toBe(false))
    act(() => result.current.updateTags(['row', 'later']))

    expect(window.api.journal.updateEntry).toHaveBeenNthCalledWith(1, {
      date: '2026-05-10',
      tags: ['row']
    })
    await waitFor(() =>
      expect(window.api.journal.updateEntry).toHaveBeenLastCalledWith({
        date: '2026-05-10',
        tags: ['row', 'later'],
        inlineTags: { add: ['car'], remove: ['bike', 'old'] }
      })
    )
  })

  // The editor flushes its last debounced edit only after it has unmounted, and
  // serializing is async, so that edit reaches `updateContent` after this hook
  // has already switched dates and flushed the old one (#1900).
  it('saves a late edit to the date it was typed on, not the date now open', async () => {
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const { result, rerender } = renderHook(({ date }) => useJournalEntry(date), {
      wrapper,
      initialProps: { date: '2026-05-10' }
    })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    const updateTenth = result.current.updateContent

    rerender({ date: '2026-05-11' })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-11'))
    updateEntry.mockClear()

    act(() => {
      updateTenth('Typed on the tenth')
    })
    await act(async () => {
      await vi.runOnlyPendingTimersAsync()
    })

    expect(updateEntry).toHaveBeenCalledWith({ date: '2026-05-10', content: 'Typed on the tenth' })
    expect(updateEntry).not.toHaveBeenCalledWith(expect.objectContaining({ date: '2026-05-11' }))
    expect(result.current.isDirty).toBe(false)
  })

  it('shows the refusal of a save made for a day no longer open', async () => {
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const refusal = {
      kind: 'invalid',
      code: 'journal_folder_held',
      message: 'The journal folder was moved outside the app.'
    }
    const { result, rerender } = renderHook(({ date }) => useJournalEntry(date), {
      wrapper,
      initialProps: { date: '2026-05-10' }
    })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    const updateTenth = result.current.updateContent

    // Refused twice: the save the switch flushes, and the one sent again after it.
    updateEntry.mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal)
    act(() => {
      updateTenth('Pending old date')
    })
    rerender({ date: '2026-05-11' })
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(refusal.message))
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-11'))

    toastError.mockClear()
    updateEntry.mockRejectedValueOnce(refusal)
    act(() => {
      updateTenth('Typed on the tenth')
    })
    await act(async () => {
      await vi.runOnlyPendingTimersAsync()
    })
    expect(updateEntry).toHaveBeenLastCalledWith({
      date: '2026-05-10',
      content: 'Typed on the tenth'
    })
    expect(toastError).toHaveBeenCalledWith(refusal.message)
  })

  it('saves a late edit straight away once the journal has unmounted', async () => {
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    const updateTenth = result.current.updateContent

    unmount()
    updateEntry.mockClear()
    updateTenth('Typed while closing')
    await act(async () => {
      await Promise.resolve()
    })

    // No timer advanced: the unmount flush and the save registry are both gone,
    // so a debounce parked now would be invisible to quit.
    expect(updateEntry).toHaveBeenCalledWith({ date: '2026-05-10', content: 'Typed while closing' })
  })

  // #4146: with TanStack's default mutation network mode the WebView's `offline` event paused the
  // save in renderer memory, so the quit flush never finished and the entry was lost.
  it('saves an entry typed on an empty day while the WebView reports offline, before quit gives up', async () => {
    queryClient = new QueryClient({ defaultOptions: APP_QUERY_DEFAULT_OPTIONS })
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    onlineManager.setOnline(false)
    try {
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => {
        result.current.updateContent('Typed offline')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })
      let flushed = false
      void flushAllPendingSaves().then(() => {
        flushed = true
      })
      // Main waits FLUSH_WINDOW_TIMEOUT (2 s) for the renderer's flush at quit.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })

      expect(flushed).toBe(true)
      expect(updateEntry).toHaveBeenCalledWith({ date: '2026-05-10', content: 'Typed offline' })
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('handles created, updated, deleted, and external journal events', async () => {
    let created: ((event: any) => void) | null = null
    let updated: ((event: any) => void) | null = null
    let deleted: ((event: any) => void) | null = null
    let external: ((event: any) => void) | null = null

    ;(window.api.onJournalEntryCreated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      created = cb
      return vi.fn()
    })
    ;(window.api.onJournalEntryUpdated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      updated = cb
      return vi.fn()
    })
    ;(window.api.onJournalEntryDeleted as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      deleted = cb
      return vi.fn()
    })
    ;(window.api.onJournalExternalChange as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      external = cb
      return vi.fn()
    })

    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

    const createdEntry = createMockJournalEntry({ date: '2026-05-10', content: 'created event' })
    act(() => {
      created?.({ date: '2026-05-10', entry: createdEntry })
    })
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toEqual(createdEntry)

    const externalEntry = createMockJournalEntry({ date: '2026-05-10', content: 'external edit' })
    act(() => {
      updated?.({ date: '2026-05-10', entry: externalEntry, source: 'external' })
    })
    expect(result.current.externalUpdateCount).toBe(1)
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toEqual(externalEntry)

    const localEntry = createMockJournalEntry({ date: '2026-05-10', content: 'local clean edit' })
    act(() => {
      updated?.({ date: '2026-05-10', entry: localEntry })
    })
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toEqual(localEntry)

    act(() => {
      deleted?.({ date: '2026-05-10' })
    })
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toBeNull()

    act(() => {
      external?.({ date: '2026-05-10', type: 'modified' })
      external?.({ date: '2026-05-10', type: 'deleted' })
    })
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toBeNull()
  })

  it('keeps another day current when main writes it, so opening it shows the write', async () => {
    // A block moved to tomorrow while today is open: main writes tomorrow, and
    // the adjacent-day prefetch already cached it as having no entry.
    let updated: ((event: any) => void) | null = null
    let deleted: ((event: any) => void) | null = null
    ;(window.api.onJournalEntryUpdated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      updated = cb
      return vi.fn()
    })
    ;(window.api.onJournalEntryDeleted as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      deleted = cb
      return vi.fn()
    })

    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    queryClient.setQueryData(['journal', 'entries', '2026-05-11'], null)

    const moved = createMockJournalEntry({ date: '2026-05-11', content: '- [ ] Moved' })
    act(() => {
      updated?.({ date: '2026-05-11', entry: moved })
    })
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-11'])).toEqual(moved)

    act(() => {
      deleted?.({ date: '2026-05-11' })
    })
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-11'])).toBeNull()
  })

  // #4206: a Turn into notes flushes the day's typing, then deletes the day. Typing made between
  // the two reached no file; the day's delete event must not drop it.
  it('saves typing the day holds when the day is deleted, unless this page deleted it', async () => {
    let deleted: ((event: { date: string }) => void) | null = null
    ;(window.api.onJournalEntryDeleted as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      deleted = cb
      return vi.fn()
    })
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

    act(() => result.current.updateContent('Typed after the flush'))
    await act(async () => {
      deleted?.({ date: '2026-05-10' })
      await Promise.resolve()
    })
    expect(updateEntry).toHaveBeenCalledWith({
      date: '2026-05-10',
      content: 'Typed after the flush'
    })
    await waitFor(() => expect(result.current.isDirty).toBe(false))

    updateEntry.mockClear()
    // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
    ;(window.api.journal.deleteEntry as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
      deleted?.({ date: '2026-05-10' })
      return Promise.resolve({ success: true })
    })
    act(() => result.current.updateContent('Deleted with the day'))
    await act(async () => {
      expect(await result.current.deleteEntry()).toEqual({ success: true })
    })
    await act(async () => {
      await vi.runOnlyPendingTimersAsync()
    })
    expect(updateEntry).not.toHaveBeenCalled()
    expect(result.current.isDirty).toBe(false)
    expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toBeNull()
  })

  it('shows a dropped-event refetch of the open day in its editor when the text changed', async () => {
    let dropped: (() => void) | null = null
    const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>
    api.onJournalEventsDropped.mockImplementation((cb) => {
      dropped = cb
      return vi.fn()
    })
    const getEntry = window.api.journal.getEntry as ReturnType<typeof vi.fn>
    const shown = createMockJournalEntry({ date: '2026-05-10', content: 'shown' })
    getEntry.mockResolvedValue(shown)
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    const before = result.current.externalUpdateCount
    const reads = () => getEntry.mock.calls.filter(([date]) => date === '2026-05-10').length
    // The load, and the read once the editor opened.
    await waitFor(() => expect(reads()).toBe(2))

    // Nothing changed: the editor keeps its cursor.
    act(() => {
      dropped?.()
    })
    await waitFor(() => expect(reads()).toBe(3))
    expect(result.current.externalUpdateCount).toBe(before)

    getEntry.mockResolvedValue(
      createMockJournalEntry({ date: '2026-05-10', content: 'changed while missed' })
    )
    act(() => {
      dropped?.()
    })
    await waitFor(() => expect(result.current.externalUpdateCount).toBe(before + 1))
    expect(result.current.entry?.content).toBe('changed while missed')
  })

  it('keeps a save that lands while a dropped-event refetch is in flight', async () => {
    let dropped: (() => void) | null = null
    const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>
    api.onJournalEventsDropped.mockImplementation((cb) => {
      dropped = cb
      return vi.fn()
    })
    const getEntry = window.api.journal.getEntry as ReturnType<typeof vi.fn>
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    let answer: (entry: JournalEntry) => void = () => {}
    getEntry.mockReturnValueOnce(
      new Promise<JournalEntry>((resolve) => {
        answer = resolve
      })
    )
    act(() => {
      dropped?.()
    })
    const before = result.current.externalUpdateCount

    act(() => {
      result.current.updateContent('typed and saved')
    })
    await act(async () => {
      await result.current.saveNow()
    })
    // The read began before the save, so it holds the text from before it.
    await act(async () => {
      answer(createMockJournalEntry({ date: '2026-05-10', content: 'Existing' }))
      await Promise.resolve()
    })

    const cached = queryClient.getQueryData<JournalEntry>(['journal', 'entries', '2026-05-10'])
    expect(cached?.content).toBe('typed and saved')
    expect(result.current.externalUpdateCount).toBe(before)
  })

  it('keeps typing not yet rendered when a dropped-event refetch lands', async () => {
    let dropped: (() => void) | null = null
    const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>
    api.onJournalEventsDropped.mockImplementation((cb) => {
      dropped = cb
      return vi.fn()
    })
    const getEntry = window.api.journal.getEntry as ReturnType<typeof vi.fn>
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    let answer: (entry: JournalEntry) => void = () => {}
    getEntry.mockReturnValueOnce(
      new Promise<JournalEntry>((resolve) => {
        answer = resolve
      })
    )
    act(() => {
      dropped?.()
    })
    const before = result.current.externalUpdateCount

    // The keystroke and the read's answer land before React renders the keystroke.
    await act(async () => {
      result.current.updateContent('typed')
      answer(createMockJournalEntry({ date: '2026-05-10', content: 'changed outside' }))
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })

    expect(result.current.externalUpdateCount).toBe(before)
    expect(result.current.isDirty).toBe(true)
  })

  // Typing not saved yet never reached the file, so nothing else holds it. Its save writes over
  // the outside edit, which the core keeps as a version, as a note's save does (#3530). A tags
  // save never writes the text, so an outside edit that came during it stays in the file and
  // reaches the day once the save ends (#3967).
  it('keeps unsaved typing over an outside edit and saves it, and takes one a tags save ran over', async () => {
    let updated: ((event: any) => void) | null = null
    ;(window.api.onJournalEntryUpdated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
      updated = cb
      return vi.fn()
    })
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const key = ['journal', 'entries', '2026-05-10']
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    const shown = queryClient.getQueryData(key)
    const outside = createMockJournalEntry({ date: '2026-05-10', content: 'outside edit' })
    const outsideEdit = () => {
      act(() => {
        updated?.({ date: '2026-05-10', entry: outside, source: 'external' })
      })
    }

    act(() => {
      result.current.updateContent('typed, not saved')
    })
    outsideEdit()
    expect(result.current.externalUpdateCount).toBe(0)
    expect(queryClient.getQueryData(key)).toEqual(shown)
    expect(result.current.isDirty).toBe(true)
    await act(async () => {
      await vi.runOnlyPendingTimersAsync()
    })
    expect(updateEntry).toHaveBeenLastCalledWith({
      date: '2026-05-10',
      content: 'typed, not saved'
    })
    await waitFor(() => expect(result.current.isDirty).toBe(false))

    let finishTagSave: () => void = () => {}
    updateEntry.mockImplementationOnce(
      // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
      (input: { date: string }) =>
        new Promise((resolve) => {
          finishTagSave = () =>
            resolve(createMockJournalEntry({ date: input.date, tags: ['kept'] }))
        })
    )
    act(() => {
      result.current.updateTags(['kept'])
    })
    await waitFor(() =>
      expect(updateEntry).toHaveBeenLastCalledWith({ date: '2026-05-10', tags: ['kept'] })
    )
    outsideEdit()
    expect(result.current.externalUpdateCount).toBe(0)
    ;(window.api.journal.getEntry as ReturnType<typeof vi.fn>).mockResolvedValue(outside)
    await act(async () => finishTagSave())
    await waitFor(() => expect(result.current.externalUpdateCount).toBe(1))
    expect(queryClient.getQueryData(key)).toEqual(outside)
    expect(result.current.isDirty).toBe(false)

    // Nothing unsaved: the outside edit reloads the day.
    outsideEdit()
    expect(result.current.externalUpdateCount).toBe(2)
    expect(queryClient.getQueryData(key)).toEqual(outside)
  })

  it('refetches the open day on dropped journal events, unless it holds unsaved text', async () => {
    let dropped: (() => void) | null = null
    const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>
    api.onJournalEventsDropped.mockImplementation((cb) => {
      dropped = cb
      return vi.fn()
    })
    const getEntry = window.api.journal.getEntry as ReturnType<typeof vi.fn>
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

    const missed = createMockJournalEntry({ date: '2026-05-10', content: 'missed edit' })
    getEntry.mockResolvedValue(missed)
    act(() => {
      dropped?.()
    })
    await waitFor(() =>
      expect(queryClient.getQueryData(['journal', 'entries', '2026-05-10'])).toEqual(missed)
    )

    act(() => {
      result.current.updateContent('typed, not saved')
    })
    getEntry.mockClear()
    act(() => {
      dropped?.()
    })
    expect(getEntry).not.toHaveBeenCalled()
    expect(result.current.isDirty).toBe(true)
  })

  it('reads back the tags a tag delete took off the open day before its next tag edit', async () => {
    let external: ((event: unknown) => void) | null = null
    const api = window.api as unknown as Record<string, ReturnType<typeof vi.fn>>
    api.onJournalExternalChange.mockImplementation((cb) => {
      external = cb
      return vi.fn()
    })
    const getEntry = window.api.journal.getEntry as ReturnType<typeof vi.fn>
    getEntry.mockResolvedValue(createMockJournalEntry({ date: '2026-05-10', tags: ['x'] }))
    const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.entry?.tags).toEqual(['x']))

    // The delete changed the day's record alone (#3931) and told the day so: the page reads
    // the record back, so adding a tag next sends `[y]`, not `[x, y]`.
    getEntry.mockResolvedValue(createMockJournalEntry({ date: '2026-05-10', tags: [] }))
    act(() => {
      external?.({ date: '2026-05-10', type: 'modified' })
    })
    await waitFor(() => expect(result.current.entry?.tags).toEqual([]))
  })

  // A sidebar note opened in the same tab, or a tab switch, unmounts the page (#3967).
  it('saves typing made during a save when the page unmounts before that save ends', async () => {
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    let finishFirstSave: () => void = () => {}
    updateEntry.mockImplementationOnce(
      // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
      (input: { date: string; content?: string }) =>
        new Promise((resolve) => {
          finishFirstSave = () =>
            resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
        })
    )
    act(() => {
      result.current.updateContent('First')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    act(() => {
      result.current.updateContent('First and second')
    })

    unmount()
    await act(async () => {
      finishFirstSave()
      await vi.runOnlyPendingTimersAsync()
    })

    expect(updateEntry).toHaveBeenCalledTimes(2)
    expect(updateEntry).toHaveBeenLastCalledWith({
      date: '2026-05-10',
      content: 'First and second'
    })
  })

  // A quit right after the unmount flushes the registry, which waits for the save the page
  // left behind (#3967).
  it('makes a quit right after the page unmounts wait for the typing it saves', async () => {
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
    const finishSaves: Array<() => void> = []
    const holdSave = (input: { date: string; content?: string }) =>
      new Promise((resolve) => {
        finishSaves.push(() =>
          resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
        )
      })
    // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
    updateEntry.mockImplementationOnce(holdSave).mockImplementationOnce(holdSave)
    act(() => {
      result.current.updateContent('First')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    act(() => {
      result.current.updateContent('First and second')
    })
    unmount()

    let quitDone = false
    const quit = flushAllPendingSaves().then(() => {
      quitDone = true
      return undefined
    })
    const drain = async (): Promise<void> => {
      await act(async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve()
      })
    }
    await drain()
    expect(quitDone).toBe(false)

    finishSaves[0]()
    await drain()
    expect(updateEntry).toHaveBeenLastCalledWith({
      date: '2026-05-10',
      content: 'First and second'
    })
    expect(quitDone).toBe(false)

    finishSaves[1]()
    await drain()
    expect(quitDone).toBe(true)
    await quit
  })

  it('keeps a quit saving the day opened again after the page that left it ends its save', async () => {
    const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
    const first = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(first.result.current.loadedForDate).toBe('2026-05-10'))
    let finishFirstSave: () => void = () => {}
    updateEntry.mockImplementationOnce(
      // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
      (input: { date: string; content?: string }) =>
        new Promise((resolve) => {
          finishFirstSave = () =>
            resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
        })
    )
    act(() => {
      first.result.current.updateContent('First')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    act(() => {
      first.result.current.updateContent('First and second')
    })
    first.unmount()
    const second = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
    await waitFor(() => expect(second.result.current.loadedForDate).toBe('2026-05-10'))
    await act(async () => {
      finishFirstSave()
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
    expect(updateEntry).toHaveBeenLastCalledWith({
      date: '2026-05-10',
      content: 'First and second'
    })

    act(() => {
      second.result.current.updateContent('Typed on the day opened again')
    })
    await act(async () => {
      await flushAllPendingSaves()
    })

    expect(updateEntry).toHaveBeenLastCalledWith({
      date: '2026-05-10',
      content: 'Typed on the day opened again'
    })
  })

  describe('another writer on the open day', () => {
    // The journal editor of a day opened with no entry has no CRDT doc (ContentArea
    // `mountedWithoutNote`), so Rust's writes reach it only through this hook. A block moved here
    // from another window must reload that editor, or its next keystroke saves the older body
    // over the day.
    let created: ((event: any) => void) | null = null
    let updated: ((event: any) => void) | null = null
    const getEntry = (): ReturnType<typeof vi.fn> =>
      window.api.journal.getEntry as ReturnType<typeof vi.fn>

    beforeEach(() => {
      getEntry().mockResolvedValue(null)
      ;(window.api.onJournalEntryCreated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
        created = cb
        return vi.fn()
      })
      ;(window.api.onJournalEntryUpdated as ReturnType<typeof vi.fn>).mockImplementation((cb) => {
        updated = cb
        return vi.fn()
      })
    })

    it('reloads the editor with a block another window moved onto the empty day', async () => {
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      const moved = createMockJournalEntry({ date: '2026-05-10', content: '- [ ] Moved' })
      getEntry().mockResolvedValue(moved)
      act(() => created?.({ date: '2026-05-10', entry: moved }))

      await waitFor(() => expect(result.current.externalUpdateCount).toBe(1))
      expect(result.current.entry?.content).toBe('- [ ] Moved')

      // A second move lands on the day the editor still holds without a doc.
      const again = createMockJournalEntry({
        date: '2026-05-10',
        content: '- [ ] Moved\n\n- [ ] Again'
      })
      getEntry().mockResolvedValue(again)
      act(() => updated?.({ date: '2026-05-10', entry: again }))
      await waitFor(() => expect(result.current.externalUpdateCount).toBe(2))
      expect(result.current.entry?.content).toBe('- [ ] Moved\n\n- [ ] Again')
    })

    it('keeps unsaved typing and the moved block when both land at once', async () => {
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => result.current.updateContent('Typed'))
      const moved = createMockJournalEntry({ date: '2026-05-10', content: '- [ ] Moved' })
      act(() => created?.({ date: '2026-05-10', entry: moved }))

      expect(result.current.entry?.content).toBe('Typed\n\n- [ ] Moved')
      expect(result.current.externalUpdateCount).toBe(1)
      await act(async () => {
        await flushAllPendingSaves()
      })
      expect(window.api.journal.updateEntry).toHaveBeenLastCalledWith(
        expect.objectContaining({ date: '2026-05-10', content: 'Typed\n\n- [ ] Moved' })
      )
    })

    it('reads the day again when a block moved onto it while its first save ran', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      let answer: (entry: unknown) => void = () => {}
      // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
      updateEntry.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => result.current.updateContent('Typed'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(updateEntry).toHaveBeenCalledTimes(1)
      // The save wrote first; the move appended after it, and told the page before the save's
      // reply came.
      const moved = createMockJournalEntry({
        date: '2026-05-10',
        content: 'Typed\n\n- [ ] Moved'
      })
      getEntry().mockResolvedValue(moved)
      act(() => created?.({ date: '2026-05-10', entry: moved }))
      await act(async () => {
        answer(createMockJournalEntry({ date: '2026-05-10', content: 'Typed' }))
        for (let i = 0; i < 20; i++) await Promise.resolve()
      })

      await waitFor(() => expect(result.current.externalUpdateCount).toBe(1))
      expect(result.current.entry?.content).toBe('Typed\n\n- [ ] Moved')
    })

    it('keeps a moved block when typing is reported while the day is read again', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      getEntry().mockResolvedValue(
        createMockJournalEntry({ date: '2026-05-10', content: 'Morning' })
      )
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
      await act(async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve()
      })

      const moved = createMockJournalEntry({
        date: '2026-05-10',
        content: 'Morning\n\n- [ ] Moved'
      })
      let answer: (entry: unknown) => void = () => {}
      // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
      getEntry().mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      act(() => updated?.({ date: '2026-05-10', entry: moved }))
      // The editor reports typing made on the text it showed before the read lands.
      act(() => result.current.updateContent('Morning typed'))
      await act(async () => {
        answer(moved)
        for (let i = 0; i < 20; i++) await Promise.resolve()
      })
      await act(async () => {
        await flushAllPendingSaves()
      })

      expect(updateEntry).toHaveBeenLastCalledWith(
        expect.objectContaining({ date: '2026-05-10', content: 'Morning typed\n\n- [ ] Moved' })
      )
      expect(result.current.entry?.content).toBe('Morning typed\n\n- [ ] Moved')
    })

    it('treats the echo of its own save as no change', async () => {
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), { wrapper })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => result.current.updateContent('Typed'))
      await act(async () => {
        await flushAllPendingSaves()
      })
      act(() =>
        created?.({
          date: '2026-05-10',
          entry: createMockJournalEntry({ date: '2026-05-10', content: 'Typed' })
        })
      )
      await act(async () => {
        await vi.runOnlyPendingTimersAsync()
      })

      expect(result.current.externalUpdateCount).toBe(0)
    })
  })

  describe('leaving the vault', () => {
    const VAULT_A = '/vaults/a'
    const VAULT_B = '/vaults/b'
    let lifecycle: VaultWorkspaceLifecycle

    const vaultWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <VaultWorkspaceLifecycleContext.Provider value={lifecycle}>
          <VaultScopeProvider vaultPath={VAULT_A}>{children}</VaultScopeProvider>
        </VaultWorkspaceLifecycleContext.Provider>
      </QueryClientProvider>
    )

    const openVault = (path: string): void =>
      setCachedVaultStatus({
        isOpen: true,
        path,
        isIndexing: false,
        indexProgress: 0,
        error: null
      })

    beforeEach(() => {
      lifecycle = createVaultWorkspaceLifecycle()
      openVault(VAULT_A)
    })

    // Hiding a workspace runs its cleanups after main has opened the next
    // vault; a date-addressed save would overwrite that vault's entry.
    it('does not save pending edits from a hidden workspace cleanup', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), {
        wrapper: vaultWrapper
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => {
        result.current.updateContent('Typed in vault A')
      })
      updateEntry.mockClear()
      openVault(VAULT_B)
      lifecycle.hidden = true
      unmount()
      await act(async () => {
        await vi.runOnlyPendingTimersAsync()
      })

      expect(updateEntry).not.toHaveBeenCalled()
      expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('2026-05-10'))
    })

    it('does not save pending edits once another vault is open', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), {
        wrapper: vaultWrapper
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => {
        result.current.updateContent('Typed in vault A')
      })
      updateEntry.mockClear()
      openVault(VAULT_B)
      unmount()
      await act(async () => {
        await vi.runOnlyPendingTimersAsync()
      })

      expect(updateEntry).not.toHaveBeenCalled()
    })

    it('still saves pending edits on unmount while its vault is open', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), {
        wrapper: vaultWrapper
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      act(() => {
        result.current.updateContent('Closing the tab')
      })
      unmount()
      await act(async () => {
        await Promise.resolve()
      })

      expect(updateEntry).toHaveBeenCalledWith({ date: '2026-05-10', content: 'Closing the tab' })
    })

    // The page unmounted during a save and waits for it before saving the typing made during
    // it. A switch that ends in that wait leaves the next vault open (#3967).
    it('does not save typing left by an unmount once another vault opened during its wait', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), {
        wrapper: vaultWrapper
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
      let finishFirstSave: () => void = () => {}
      updateEntry.mockClear()
      updateEntry.mockImplementationOnce(
        // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
        (input: { date: string; content?: string }) =>
          new Promise((resolve) => {
            finishFirstSave = () =>
              resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
          })
      )
      act(() => {
        result.current.updateContent('Typed in vault A')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      act(() => {
        result.current.updateContent('Typed in vault A, and more')
      })
      unmount()

      openVault(VAULT_B)
      await act(async () => {
        finishFirstSave()
        await vi.runOnlyPendingTimersAsync()
      })

      expect(updateEntry).toHaveBeenCalledTimes(1)
      expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('2026-05-10'))
    })

    // The switch names its target, then flushes the registry while this vault is still open.
    it('saves typing left by an unmount into its vault when a switch flushes during its wait', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      const { result, unmount } = renderHook(() => useJournalEntry('2026-05-10'), {
        wrapper: vaultWrapper
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))
      let finishFirstSave: () => void = () => {}
      updateEntry.mockClear()
      updateEntry.mockImplementationOnce(
        // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
        (input: { date: string; content?: string }) =>
          new Promise((resolve) => {
            finishFirstSave = () =>
              resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
          })
      )
      act(() => {
        result.current.updateContent('Typed in vault A')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      act(() => {
        result.current.updateContent('Typed in vault A, and more')
      })
      unmount()

      try {
        beginVaultSwitch({ path: VAULT_B, name: 'b' }, null)
        await act(async () => {
          const flushed = flushAllPendingSaves()
          finishFirstSave()
          await flushed
        })
      } finally {
        endVaultSwitch(false)
      }

      expect(updateEntry).toHaveBeenCalledTimes(2)
      expect(updateEntry).toHaveBeenLastCalledWith({
        date: '2026-05-10',
        content: 'Typed in vault A, and more'
      })
    })

    // The switch flushes the registry before main closes the vault. A save
    // already in flight used to make that flush return early, leaving the
    // edits typed during it unsaved.
    it('pre-switch flush waits for an in-flight save and saves the remainder', async () => {
      const updateEntry = window.api.journal.updateEntry as ReturnType<typeof vi.fn>
      const { result } = renderHook(() => useJournalEntry('2026-05-10'), {
        wrapper: vaultWrapper
      })
      await waitFor(() => expect(result.current.loadedForDate).toBe('2026-05-10'))

      let finishFirstSave: () => void = () => {}
      updateEntry.mockClear()
      updateEntry.mockImplementationOnce(
        // oxlint-disable-next-line typescript/no-misused-promises -- mockImplementation is typed as a void-returning callback; resolving a Promise is what the mocked IPC method does
        (input: { date: string; content?: string }) =>
          new Promise((resolve) => {
            finishFirstSave = () =>
              resolve(createMockJournalEntry({ date: input.date, content: input.content ?? '' }))
          })
      )

      act(() => {
        result.current.updateContent('First')
      })
      // The save's delay only: running every pending timer would pass the 10 s wait on a write
      // that does not answer, which ends the save in flight.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(updateEntry).toHaveBeenCalledTimes(1)

      act(() => {
        result.current.updateContent('First and second')
      })

      let flushed = false
      let flush: Promise<void> = Promise.resolve()
      act(() => {
        flush = flushAllPendingSaves().then(() => {
          flushed = true
          return undefined
        })
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(flushed).toBe(false)

      await act(async () => {
        finishFirstSave()
        await flush
      })

      expect(updateEntry).toHaveBeenCalledTimes(2)
      expect(updateEntry).toHaveBeenLastCalledWith({
        date: '2026-05-10',
        content: 'First and second'
      })
      expect(result.current.isDirty).toBe(false)
    })
  })
})

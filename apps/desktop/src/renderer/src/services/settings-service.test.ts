import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  commands: {
    settingsGetGroup: vi.fn(),
    settingsSetGroup: vi.fn(),
    settingsGetPath: vi.fn(),
    settingsGetLocal: vi.fn(),
    settingsSetLocal: vi.fn(),
    settingsResetKeyboard: vi.fn(),
    settingsGetAi: vi.fn(),
    settingsSetAi: vi.fn(),
    settingsGet: vi.fn(),
    settingsSet: vi.fn(),
    aiGetModelStatus: vi.fn(),
    settingsGetCalendarProvider: vi.fn(),
    settingsSetCalendarProvider: vi.fn(),
    settingsDownloadVoiceModel: vi.fn(),
    settingsSetVoiceTranscriptionOpenaiKey: vi.fn(),
    deepLinkTakePendingSection: vi.fn(),
    logWrite: vi.fn()
  },
  listeners: new Map<string, Array<(event: { payload: unknown }) => void>>(),
  warn: vi.fn()
}))
const SETTINGS_PAGE = {
  operation: 'pull',
  items: [{ itemId: 'synced_settings', type: 'settings', itemOperation: 'update' }]
}

vi.mock('../lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: mocks.warn, error: vi.fn() })
}))

vi.mock('../../../generated/bindings', () => {
  const event = (name: string) => ({
    listen: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
      mocks.listeners.set(name, [...(mocks.listeners.get(name) ?? []), handler])
      return () => undefined
    })
  })
  return {
    commands: mocks.commands,
    events: {
      settingsChangedEvent: event('changed'),
      settingsOpenSectionEvent: event('open'),
      syncItemSyncedEvent: event('synced')
    }
  }
})

import { MAX_SAVED_TAG_SEARCHES, type TagSearch } from '@memry/contracts/tag-searches-api'
import { onSettingsChanged, onSettingsOpenRequested, settingsService } from './settings-service'

const SEARCH: TagSearch = {
  id: 's',
  name: 'Work',
  tags: ['work', 'urgent'],
  createdAt: '2026-01-01'
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Delivers an event to every handler a subscriber registered, as Tauri does. */
const emit = (name: 'changed' | 'synced' | 'open', payload: unknown) =>
  mocks.listeners.get(name)?.forEach((handler) => handler({ payload }))

/** One pulled page that holds the settings record, through the 150 ms coalescing window. */
async function pullSettingsPage(): Promise<void> {
  vi.useFakeTimers()
  try {
    emit('synced', SETTINGS_PAGE)
    await vi.advanceTimersByTimeAsync(150)
  } finally {
    vi.useRealTimers()
  }
  await flush()
}

const stops: Array<() => void> = []
/** The shared page reader is module state: every test unsubscribes what it subscribed. */
const subscribe = (callback: Parameters<typeof onSettingsChanged>[0]): (() => void) => {
  const stop = onSettingsChanged(callback)
  stops.push(stop)
  return stop
}

describe('settingsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
  })

  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
  })

  it('fills the per-surface defaults under the sidebar sort modes a user changed', async () => {
    mocks.commands.settingsGetGroup.mockResolvedValue({ sortModes: { notes: 'title-asc' } })

    const modes = await settingsService.getSidebarSortModes()

    expect(modes.notes).toBe('title-asc')
    expect(Object.keys(modes).length).toBeGreaterThan(1)
  })

  it('answers the calendar provider calls in the shapes the settings panels read', async () => {
    mocks.commands.settingsGetCalendarProvider.mockResolvedValue(null)
    mocks.commands.settingsSetCalendarProvider.mockRejectedValue({
      code: 'settings_invalid_value',
      message: 'Unsupported calendar provider: outlook'
    })

    expect(await settingsService.getCalendarProviderSettings({ provider: 'outlook' })).toBeNull()
    expect(
      await settingsService.setCalendarProviderSettings({
        provider: 'outlook',
        updates: { agentReadEventsConsent: true }
      })
    ).toEqual({ success: false, error: 'Unsupported calendar provider: outlook' })

    await settingsService.setCalendarGoogleSettings({ pushEventsToGoogle: false })
    expect(mocks.commands.settingsSetGroup).toHaveBeenCalledWith('calendar.google', {
      pushEventsToGoogle: false
    })
  })

  it('reads and writes a flat key as settings.get and settings.set do in Electron', async () => {
    mocks.commands.settingsGet.mockResolvedValueOnce('codex_cli')
    await expect(settingsService.get('ai.summarizeAgent')).resolves.toBe('codex_cli')
    expect(mocks.commands.settingsGet).toHaveBeenCalledWith('ai.summarizeAgent')

    mocks.commands.settingsSet.mockResolvedValueOnce(null)
    await expect(settingsService.set('ai.summarizeAgent', 'claude_code')).resolves.toEqual({
      success: true
    })
    expect(mocks.commands.settingsSet).toHaveBeenCalledWith('ai.summarizeAgent', 'claude_code')

    mocks.commands.settingsSet.mockRejectedValueOnce({ message: 'No vault is open' })
    await expect(settingsService.set('ai.summarizeAgent', 'x')).resolves.toEqual({
      success: false,
      error: 'No vault is open'
    })
  })

  it('reads the embedding model status through its command', async () => {
    const status = {
      name: 'm',
      dimension: 384,
      loaded: true,
      downloaded: true,
      loading: false,
      error: null,
      embeddingCount: 3
    }
    mocks.commands.aiGetModelStatus.mockResolvedValueOnce(status)
    await expect(settingsService.getAIModelStatus()).resolves.toEqual(status)
  })

  it('reads and writes the AI switches through their own commands', async () => {
    const ai = {
      enabled: true,
      imageEmbeddings: true,
      summarizeLongNotes: true,
      summarizeAgent: 'codex_cli'
    }
    mocks.commands.settingsGetAi.mockResolvedValue(ai)
    await expect(settingsService.getAISettings()).resolves.toEqual(ai)

    mocks.commands.settingsSetAi.mockResolvedValueOnce(null)
    await expect(settingsService.setAISettings({ summarizeLongNotes: false })).resolves.toEqual({
      success: true
    })
    expect(mocks.commands.settingsSetAi).toHaveBeenCalledWith({ summarizeLongNotes: false })

    mocks.commands.settingsSetAi.mockRejectedValueOnce({ message: 'No vault is open' })
    await expect(settingsService.setAISettings({ enabled: false })).resolves.toEqual({
      success: false,
      error: 'No vault is open'
    })
  })

  it('hands an AI listener the written switches read from the AI command', async () => {
    mocks.commands.settingsGetAi.mockResolvedValue({
      enabled: false,
      imageEmbeddings: true,
      summarizeLongNotes: false,
      summarizeAgent: 'auto'
    })
    const seen: unknown[] = []
    subscribe((change) => seen.push(change))

    emit('changed', { key: 'ai', fields: ['enabled'] })
    await flush()

    expect(seen).toEqual([{ key: 'ai', value: { enabled: false } }])
    expect(mocks.commands.settingsGetGroup).not.toHaveBeenCalled()
  })

  it('resolves a rejected write as { success: false, error } like the Electron handlers', async () => {
    mocks.commands.settingsSetGroup.mockRejectedValue({ message: 'settings_invalid_value' })

    await expect(settingsService.setGeneralSettings({ theme: 'nope' })).resolves.toEqual({
      success: false,
      error: 'settings_invalid_value'
    })
  })

  it('answers the voice model download and key writes in the Electron result shape', async () => {
    mocks.commands.settingsDownloadVoiceModel.mockResolvedValueOnce(null)
    await expect(settingsService.downloadVoiceModel('tr')).resolves.toEqual({ success: true })
    expect(mocks.commands.settingsDownloadVoiceModel).toHaveBeenCalledWith('tr')
    mocks.commands.settingsDownloadVoiceModel.mockRejectedValueOnce({
      kind: 'transport',
      code: 'voice_model_download_failed',
      message: 'tr-az.tzf.gz does not match its pinned SHA-256'
    })
    await expect(settingsService.downloadVoiceModel('tr')).resolves.toEqual({
      success: false,
      error: 'tr-az.tzf.gz does not match its pinned SHA-256'
    })

    mocks.commands.settingsSetVoiceTranscriptionOpenaiKey.mockRejectedValueOnce({
      message: 'Failed to store voice transcription API key: locked'
    })
    await expect(settingsService.setVoiceTranscriptionOpenAIKey('sk-1')).resolves.toEqual({
      success: false,
      error: 'Failed to store voice transcription API key: locked'
    })
    expect(mocks.commands.settingsSetVoiceTranscriptionOpenaiKey).toHaveBeenCalledWith('sk-1')
  })

  it('reads callout types as a list and writes only the changed entries, null for a removal', async () => {
    const note = { name: 'note-x', label: 'Note X', icon: 'info', color: '#336699' }
    mocks.commands.settingsGetPath.mockResolvedValue({
      'note-x': note,
      gone: { ...note, name: 'gone' }
    })

    const list = await settingsService.getCalloutTypes()
    expect(Array.isArray(list)).toBe(true)

    mocks.commands.settingsSetGroup.mockResolvedValue(null)
    mocks.commands.settingsGetPath.mockResolvedValue({
      'note-x': note,
      gone: { ...note, name: 'gone' }
    })
    await settingsService.setCalloutTypes(
      list.filter((d) => (d as { name: string }).name !== 'gone')
    )

    expect(mocks.commands.settingsSetGroup).toHaveBeenCalledWith('editor', {
      calloutTypes: { gone: null }
    })
  })

  it('hands a listener the written fields as { key, value }', async () => {
    const seen: unknown[] = []
    mocks.commands.settingsGetGroup.mockResolvedValue({ theme: 'dark', fontSizePx: 16 })
    subscribe((change) => seen.push(change))
    await flush()

    emit('changed', { key: 'general', fields: ['theme'] })
    await flush()

    expect(seen).toEqual([{ key: 'general', value: { theme: 'dark' } }])
  })

  it('addresses sidebar fields as sidebar.<field> with the field value', async () => {
    const seen: unknown[] = []
    mocks.commands.settingsGetGroup.mockResolvedValue({ notesFirst: true, showFiles: true })
    subscribe((change) => seen.push(change))
    await flush()

    emit('changed', { key: 'sidebar', fields: ['notesFirst'] })
    await flush()

    expect(seen).toEqual([{ key: 'sidebar.notesFirst', value: true }])
  })

  it('hands each synced group to a listener when a pulled page holds the settings', async () => {
    const groups: Record<string, Record<string, unknown>> = {
      general: { theme: 'dark' },
      editor: { spellCheck: false },
      sidebar: { notesFirst: true }
    }
    mocks.commands.settingsGetGroup.mockImplementation(async (name: string) => groups[name] ?? {})
    mocks.commands.settingsGetPath.mockResolvedValue(null)
    const seen: Array<{ key: string; value: unknown }> = []
    subscribe((change) => seen.push(change))

    await pullSettingsPage()

    expect(seen).toContainEqual({ key: 'general', value: { theme: 'dark' } })
    expect(seen).toContainEqual({ key: 'editor', value: { spellCheck: false } })
    expect(seen).toContainEqual({ key: 'sidebar.notesFirst', value: true })
    expect(seen).toContainEqual({ key: 'journal', value: {} })
  })

  it('reads each announced group once for a pulled page, however many listeners subscribed', async () => {
    mocks.commands.settingsGetGroup.mockResolvedValue({})
    mocks.commands.settingsGetPath.mockResolvedValue(null)
    const heard = [0, 0, 0, 0, 0]
    heard.forEach((_, index) => subscribe(() => (heard[index] += 1)))

    await pullSettingsPage()

    const reads = new Map<string, number>()
    for (const [name] of mocks.commands.settingsGetGroup.mock.calls) {
      reads.set(name, (reads.get(name) ?? 0) + 1)
    }
    expect(reads.size).toBeGreaterThan(0)
    expect([...reads.values()].every((count) => count === 1)).toBe(true)
    expect(heard.every((count) => count > 0)).toBe(true)
    expect(new Set(heard).size).toBe(1)
  })

  it("announces the groups Electron broadcast for a pulled page, and keyboard, which applies a peer's rebinds live", async () => {
    const keyboard = { overrides: { 'note.new': { key: 'n', modifiers: ['mod'] } } }
    mocks.commands.settingsGetGroup.mockImplementation(async (name: string) =>
      name === 'keyboard' ? keyboard : {}
    )
    mocks.commands.settingsGetPath.mockResolvedValue(null)
    const seen: Array<{ key: string; value: unknown }> = []
    subscribe((change) => seen.push(change))

    await pullSettingsPage()

    const read = mocks.commands.settingsGetGroup.mock.calls
      .map(([name]) => String(name))
      .toSorted((a, b) => a.localeCompare(b))
    expect(read).toEqual([
      'calendar',
      'editor',
      'general',
      'inbox',
      'journal',
      'keyboard',
      'reminders',
      'sidebar'
    ])
    expect(seen).toContainEqual({ key: 'keyboard', value: keyboard })
    const announced = new Set(seen.map((change) => change.key))
    for (const silent of ['tasks', 'notes', 'sync', 'readwise']) {
      expect(announced.has(silent)).toBe(false)
    }
  })

  it('stops telling a listener about pulled pages and writes once it unsubscribes', async () => {
    mocks.commands.settingsGetGroup.mockResolvedValue({ theme: 'dark' })
    mocks.commands.settingsGetPath.mockResolvedValue(null)
    const stayed: unknown[] = []
    const left: unknown[] = []
    subscribe((change) => stayed.push(change))
    const stopLeaving = subscribe((change) => left.push(change))
    stopLeaving()

    await pullSettingsPage()
    expect(stayed.length).toBeGreaterThan(0)

    emit('changed', { key: 'general', fields: ['theme'] })
    await flush()
    expect(left).toEqual([])

    for (const stop of stops.splice(0)) stop()
    mocks.commands.settingsGetGroup.mockClear()
    await pullSettingsPage()

    expect(mocks.commands.settingsGetGroup).not.toHaveBeenCalled()
  })

  it('tells every other listener about a pulled page when one listener throws', async () => {
    mocks.commands.settingsGetGroup.mockResolvedValue({ theme: 'dark' })
    mocks.commands.settingsGetPath.mockResolvedValue(null)
    const heard: unknown[] = []
    subscribe(() => {
      throw new Error('listener failed')
    })
    subscribe((change) => heard.push(change))

    await pullSettingsPage()

    expect(heard).toContainEqual({ key: 'general', value: { theme: 'dark' } })
  })

  it('reads tag searches from the flat device-local key, dropping malformed entries', async () => {
    mocks.commands.settingsGetLocal.mockResolvedValue({ searches: [{ id: 'a' }, SEARCH] })
    await expect(settingsService.getTagSearches()).resolves.toEqual([SEARCH])
    mocks.commands.settingsGetLocal.mockResolvedValue(null)
    await expect(settingsService.getTagSearches()).resolves.toEqual([])
    expect(mocks.commands.settingsSetLocal).not.toHaveBeenCalled()
  })

  it('resets a corrupt tag searches blob to an empty list and warns', async () => {
    for (const stored of ['x', [SEARCH], { searches: 5 }]) {
      vi.clearAllMocks()
      mocks.commands.settingsGetLocal.mockResolvedValue(stored)
      await expect(settingsService.getTagSearches()).resolves.toEqual([])
      expect(mocks.commands.settingsSetLocal).toHaveBeenCalledWith('tagSearches', { searches: [] })
      expect(mocks.warn).toHaveBeenCalled()
    }
    mocks.commands.settingsSetLocal.mockRejectedValueOnce(new Error('no vault'))
    await expect(settingsService.getTagSearches()).resolves.toEqual([])
  })

  it('re-validates tag searches before writing and caps the list', async () => {
    const many = Array.from({ length: MAX_SAVED_TAG_SEARCHES + 5 }, (_, i) => ({
      ...SEARCH,
      id: `s${i}`
    }))
    const saved = await settingsService.setTagSearches([{ id: 'bad' }, ...many] as TagSearch[])
    const expected = many.slice(0, MAX_SAVED_TAG_SEARCHES)
    expect(saved).toEqual(expected)
    expect(mocks.commands.settingsSetLocal).toHaveBeenCalledWith('tagSearches', {
      searches: expected
    })
  })

  it('reads graph views as Electron does: none stored, or a malformed blob, is no views', async () => {
    for (const stored of [null, {}, { views: 'x', lastState: 3 }]) {
      mocks.commands.settingsGetLocal.mockResolvedValue(stored)
      await expect(settingsService.getGraphViews()).resolves.toEqual({
        views: [],
        lastState: null
      })
    }
  })

  it('merges a graph views patch into the stored views and writes the parsed result', async () => {
    mocks.commands.settingsGetLocal.mockResolvedValue(null)
    const next = await settingsService.setGraphViews({ lastState: null, junk: 1 })
    expect(next).toEqual({ views: [], lastState: null })
    expect(mocks.commands.settingsSetLocal).toHaveBeenCalledWith('graphViews', next)
  })
})

describe('onSettingsOpenRequested', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
  })

  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
  })

  it('opens the section a cold-start link left pending once the listener is live', async () => {
    mocks.commands.deepLinkTakePendingSection
      .mockResolvedValueOnce('account')
      .mockResolvedValue(null)
    const opened = vi.fn()

    stops.push(onSettingsOpenRequested(opened))
    await flush()

    expect(opened).toHaveBeenCalledExactlyOnceWith('account')
  })

  it('opens nothing on mount when no link is pending', async () => {
    mocks.commands.deepLinkTakePendingSection.mockResolvedValue(null)
    const opened = vi.fn()

    stops.push(onSettingsOpenRequested(opened))
    await flush()

    expect(opened).not.toHaveBeenCalled()
  })

  it('opens an event section and clears the pending one so a later mount does not reopen it', async () => {
    mocks.commands.deepLinkTakePendingSection.mockResolvedValue(null)
    const opened = vi.fn()
    stops.push(onSettingsOpenRequested(opened))
    await flush()

    emit('open', { section: 'account' })
    await flush()

    expect(opened).toHaveBeenCalledExactlyOnceWith('account')
    expect(mocks.commands.deepLinkTakePendingSection).toHaveBeenCalledTimes(2)
  })

  it('opens nothing after unsubscribing before the pending section arrives', async () => {
    mocks.commands.deepLinkTakePendingSection.mockResolvedValue('account')
    const opened = vi.fn()

    onSettingsOpenRequested(opened)()
    await flush()

    expect(opened).not.toHaveBeenCalled()
  })
})

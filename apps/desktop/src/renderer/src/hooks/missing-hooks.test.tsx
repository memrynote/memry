import * as settings from '@/services/settings-service'
import { commands, type Value } from '../../../generated/bindings'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useActiveHeading } from './use-active-heading'
import { useCalendarPreferences, resolveDayCellClickBehavior } from './use-calendar-preferences'
import { useCountdown } from './use-countdown'
import { useDayContext } from './use-day-context'
import { useEditorSettings } from './use-editor-settings'
import { useExpandedTasks } from './use-expanded-tasks'
import { useFocusTrap } from './use-focus-trap'
import { useFolderViewEvents } from './use-folder-view-events'
import { useGraphData, useGraphReactivity, useLocalGraphData } from './use-graph-data'
import { GRAPH_VIEW_STATE_DEFAULTS } from '@memry/contracts/graph-api'
import { useGraphFilters } from './use-graph-filters'
import { useGraphSettings } from './use-graph-settings'
import { useInboxKeyboard } from './use-inbox-keyboard'
import { useJournalSettings } from './use-journal-settings'
import { useKeyboardSettings } from './use-keyboard-settings'
import { useStorageUsage } from './use-storage-usage'
import { syncService } from '@/services/sync-service'
import { useUndoableAction } from './use-undoable-action'
import { toast } from 'sonner'

const mocks = vi.hoisted(() => ({
  openTab: vi.fn(),
  setActiveTab: vi.fn(),
  tabsDispatch: vi.fn(),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  },
  flushAllPendingSaves: vi.fn(),
  hasPendingSaves: vi.fn(),
  inbox: {
    items: [] as Array<Record<string, unknown>>,
    archive: vi.fn(),
    undoArchive: vi.fn(),
    undoFile: vi.fn(),
    convertToNote: vi.fn(),
    convertToTask: vi.fn(),
    file: vi.fn(),
    snooze: vi.fn()
  },
  reminders: {
    reminders: [] as Array<Record<string, unknown>>,
    create: vi.fn(),
    delete: vi.fn(),
    dismiss: vi.fn(),
    snooze: vi.fn()
  },
  notesListeners: {} as Record<string, (...args: any[]) => void>,
  taskListeners: {} as Record<string, (...args: any[]) => void>,
  canvasListeners: {} as Record<string, (...args: any[]) => void>,
  unsubscribe: vi.fn()
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key
  })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({
    getFixedT: () => (key: string) => key
  })
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn()
  })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => mocks.logger
}))

vi.mock('@/lib/save-registry', () => ({
  flushAllPendingSaves: (...args: unknown[]) => mocks.flushAllPendingSaves(...args),
  hasPendingSaves: (...args: unknown[]) => mocks.hasPendingSaves(...args)
}))

vi.mock('@/contexts/tabs', () => ({
  useTabs: () => ({
    openTab: mocks.openTab,
    setActiveTab: mocks.setActiveTab,
    state: { activeGroupId: 'pane-a' },
    dispatch: mocks.tabsDispatch
  }),
  useTabActions: () => ({
    openTab: mocks.openTab,
    setActiveTab: mocks.setActiveTab,
    dispatch: mocks.tabsDispatch
  }),
  // The graph filters hook stores its state in the tab; outside a tab it is local.
  useTabActionsOptional: () => null
}))

vi.mock('@/services/inbox-service', () => ({
  inboxService: {
    archive: (...args: unknown[]) => mocks.inbox.archive(...args),
    undoArchive: (...args: unknown[]) => mocks.inbox.undoArchive(...args),
    undoFile: (...args: unknown[]) => mocks.inbox.undoFile(...args)
  }
}))

const graphService = vi.hoisted(() => ({ getData: vi.fn(), getLocal: vi.fn() }))

vi.mock('@/services/graph-service', () => ({ graphService }))

vi.mock('./use-inbox', () => ({
  inboxKeys: {
    lists: () => ['inbox', 'lists'],
    stats: () => ['inbox', 'stats']
  },
  useInboxList: () => ({
    items: mocks.inbox.items,
    total: mocks.inbox.items.length,
    isLoading: false
  }),
  useArchiveInboxItem: () => ({ mutateAsync: mocks.inbox.archive }),
  useConvertToNote: () => ({ mutateAsync: mocks.inbox.convertToNote }),
  useConvertToTask: () => ({ mutateAsync: mocks.inbox.convertToTask }),
  useFileInboxItem: () => ({ mutateAsync: mocks.inbox.file }),
  useSnoozeInboxItem: () => ({ mutateAsync: mocks.inbox.snooze })
}))

vi.mock('./use-reminders', () => ({
  useRemindersForTarget: () => ({
    reminders: mocks.reminders.reminders,
    isLoading: false,
    hasReminders: mocks.reminders.reminders.length > 0
  }),
  useCreateReminder: () => ({ mutateAsync: mocks.reminders.create }),
  useDeleteReminder: () => ({ mutateAsync: mocks.reminders.delete }),
  useDismissReminder: () => ({
    mutateAsync: mocks.reminders.dismiss,
    mutate: mocks.reminders.dismiss
  }),
  useSnoozeReminder: () => ({ mutateAsync: mocks.reminders.snooze })
}))

vi.mock('@/hooks/use-keyboard-shortcuts', () => ({
  isInputFocused: vi.fn(() => false)
}))

vi.mock('@/services/notes-service', () => {
  const subscribe = (name: string) =>
    vi.fn((callback: () => void) => {
      mocks.notesListeners[name] = callback
      return mocks.unsubscribe
    })
  return {
    onNoteMoved: subscribe('moved'),
    onNoteDeleted: subscribe('deleted'),
    onNoteCreated: subscribe('created'),
    onNoteUpdated: subscribe('updated'),
    onNoteRenamed: subscribe('renamed'),
    onNoteLinksChanged: subscribe('linksChanged')
  }
})

vi.mock('@/services/tasks-service', () => {
  const subscribe = (name: string) =>
    vi.fn((callback: () => void) => {
      mocks.taskListeners[name] = callback
      return mocks.unsubscribe
    })
  return {
    onTaskCreated: subscribe('created'),
    onTaskUpdated: subscribe('updated'),
    onTaskDeleted: subscribe('deleted'),
    onTaskCompleted: subscribe('completed'),
    onTaskChange: vi.fn((changes: string[], callback: () => void) => {
      for (const change of changes) mocks.taskListeners[change] = callback
      return mocks.unsubscribe
    })
  }
})

vi.mock('@/services/canvas-service', () => {
  const subscribe = (name: string) =>
    vi.fn((callback: () => void) => {
      mocks.canvasListeners[name] = callback
      return mocks.unsubscribe
    })
  return {
    onCanvasCreated: subscribe('created'),
    onCanvasUpdated: subscribe('updated'),
    onCanvasDeleted: subscribe('deleted')
  }
})

function queryWrapper(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

function installAnimationFrame() {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
  installAnimationFrame()
  mocks.inbox.items = [
    { id: 'item-1', title: 'First', sourceUrl: 'https://example.com/one' },
    { id: 'item-2', title: 'Second', sourceUrl: 'https://example.com/two' }
  ]
  mocks.inbox.archive.mockResolvedValue({ success: true })
  mocks.inbox.undoArchive.mockResolvedValue({ success: true })
  mocks.inbox.undoFile.mockResolvedValue({ success: true })
  mocks.inbox.convertToNote.mockResolvedValue({ success: true })
  mocks.inbox.convertToTask.mockResolvedValue({ success: true })
  mocks.inbox.file.mockResolvedValue({ success: true })
  mocks.inbox.snooze.mockResolvedValue({ success: true })
  mocks.reminders.reminders = [
    { id: 'later', status: 'pending', remindAt: '2026-05-12T00:00:00.000Z' },
    { id: 'soon', status: 'snoozed', remindAt: '2026-05-11T00:00:00.000Z' },
    { id: 'done', status: 'dismissed', remindAt: '2026-05-10T00:00:00.000Z' }
  ]
  mocks.reminders.create.mockResolvedValue({ success: true })
  mocks.reminders.delete.mockResolvedValue({ success: true })
  mocks.reminders.dismiss.mockResolvedValue({ success: true })
  mocks.reminders.snooze.mockResolvedValue({ success: true })
  vi.spyOn(syncService, 'getStorageBreakdown').mockResolvedValue({
    used: 512,
    limit: 1024,
    breakdown: { notes: 256, attachments: 128, crdt: 64, other: 64 }
  })
  vi.mocked(commands.settingsGetGroup).mockImplementation(async (group): Promise<Value> => {
    switch (group) {
      case 'editor':
        return { width: 'full', toolbarMode: 'sticky' }
      case 'calendar':
        return {
          defaultView: 'week',
          firstDayOfWeek: 1,
          showWeekends: true,
          showDeclinedEvents: false,
          dayCellClickBehavior: 'journal',
          calendarPageClickOverride: 'inherit'
        }
      case 'graph':
        return {
          layout: 'circular',
          showLabels: true,
          showEdgeLabels: false,
          showTagEdges: false,
          animateLayout: true
        }
      case 'keyboard':
        return {
          overrides: { save: { key: 'S', modifiers: { meta: true } } },
          globalCapture: { key: 'Space', modifiers: { meta: true, shift: true } },
          folderNoteShortcuts: [],
          stickyShortcut: null
        }
      default:
        throw new Error('Unexpected group: ' + group)
    }
  })
  vi.spyOn(settings.settingsService, 'setKeyboardSettings').mockResolvedValue({ success: true })
  vi.spyOn(settings.settingsService, 'resetKeyboardSettings').mockResolvedValue({ success: true })
  vi.spyOn(settings.settingsService, 'setEditorSettings').mockResolvedValue({ success: true })
  vi.spyOn(settings.settingsService, 'setCalendarSettings').mockResolvedValue({ success: true })
  graphService.getData.mockResolvedValue({ nodes: [{ id: 'note-1' }], edges: [] })
  graphService.getLocal.mockResolvedValue({ nodes: [{ id: 'local-1' }], edges: [] })
  vi.mocked(commands.journalGetDayContext).mockResolvedValue({
    date: '2026-05-10',
    tasks: [{ id: 'task-1', title: 'Due today', completed: false, isOverdue: false }],
    events: [],
    overdueCount: 2
  })
  mocks.flushAllPendingSaves.mockResolvedValue(undefined)
  mocks.hasPendingSaves.mockReturnValue(false)
})

describe('navigation and keyboard hooks', () => {
  it('tracks active headings and supports manual override', async () => {
    document.body.innerHTML = '<h1 data-id="h1">One</h1><h2 data-id="h2">Two</h2>'
    const [h1, h2] = Array.from(document.querySelectorAll('[data-id]')) as HTMLElement[]
    h1.getBoundingClientRect = vi.fn(() => ({ top: 20, bottom: 40 }) as DOMRect)
    h2.getBoundingClientRect = vi.fn(() => ({ top: 80, bottom: 100 }) as DOMRect)
    const headings = [
      { id: 'h1', level: 1, text: 'One', position: 0 },
      { id: 'h2', level: 2, text: 'Two', position: 1 }
    ]
    const { result } = renderHook(() =>
      useActiveHeading({
        headings,
        offset: 90
      })
    )

    await waitFor(() => expect(result.current.activeHeadingId).toBe('h2'))
    act(() => result.current.setActiveHeading('h1'))
    expect(result.current.activeHeadingId).toBe('h1')
  })

  it('handles inbox keyboard refresh, archive, bulk archive, and source opening', () => {
    const callbacks = {
      onRefresh: vi.fn(),
      onArchiveFocusedItem: vi.fn(),
      onOpenBulkFile: vi.fn(),
      onOpenBulkTag: vi.fn(),
      onOpenBulkSnooze: vi.fn(),
      onOpenBulkArchiveDialog: vi.fn(),
      onOpenSourceUrl: vi.fn()
    }
    const { rerender } = renderHook((props) => useInboxKeyboard(props), {
      initialProps: {
        enabled: true,
        isDetailPanelOpen: false,
        isBulkOverlayOpen: false,
        isInBulkMode: false,
        focusedItemId: 'item-1',
        items: mocks.inbox.items as never,
        ...callbacks
      }
    })

    fireEvent.keyDown(window, { key: 'r' })
    expect(callbacks.onRefresh).toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('phaseI.toasts.inboxRefreshed')

    fireEvent.keyDown(window, { key: 'Delete' })
    expect(callbacks.onArchiveFocusedItem).toHaveBeenCalledWith('item-1', 'item-2')

    fireEvent.keyDown(window, { key: 'o' })
    expect(callbacks.onOpenSourceUrl).toHaveBeenCalledWith('https://example.com/one')

    rerender({
      enabled: true,
      isDetailPanelOpen: false,
      isBulkOverlayOpen: false,
      isInBulkMode: true,
      focusedItemId: 'item-1',
      items: mocks.inbox.items as never,
      ...callbacks
    })
    fireEvent.keyDown(window, { key: 'Backspace' })
    expect(callbacks.onOpenBulkArchiveDialog).toHaveBeenCalled()
  })

  it('opens the bulk file, tag, snooze and archive actions from F, T, S and E in bulk mode', () => {
    const callbacks = {
      onRefresh: vi.fn(),
      onArchiveFocusedItem: vi.fn(),
      onOpenBulkFile: vi.fn(),
      onOpenBulkTag: vi.fn(),
      onOpenBulkSnooze: vi.fn(),
      onOpenBulkArchiveDialog: vi.fn(),
      onOpenSourceUrl: vi.fn()
    }
    const baseProps = {
      enabled: true,
      isDetailPanelOpen: false,
      isBulkOverlayOpen: false,
      isInBulkMode: true,
      focusedItemId: 'item-1',
      items: mocks.inbox.items as never,
      ...callbacks
    }
    const { rerender } = renderHook((props) => useInboxKeyboard(props), {
      initialProps: baseProps
    })

    fireEvent.keyDown(window, { key: 'f' })
    fireEvent.keyDown(window, { key: 'T' })
    fireEvent.keyDown(window, { key: 's' })
    fireEvent.keyDown(window, { key: 'e' })
    expect(callbacks.onOpenBulkFile).toHaveBeenCalledTimes(1)
    expect(callbacks.onOpenBulkTag).toHaveBeenCalledTimes(1)
    expect(callbacks.onOpenBulkSnooze).toHaveBeenCalledTimes(1)
    expect(callbacks.onOpenBulkArchiveDialog).toHaveBeenCalledTimes(1)
    expect(callbacks.onArchiveFocusedItem).not.toHaveBeenCalled()

    // Modified keys, an open bulk overlay and single-item mode leave the letters alone.
    fireEvent.keyDown(window, { key: 'f', metaKey: true })
    rerender({ ...baseProps, isBulkOverlayOpen: true })
    fireEvent.keyDown(window, { key: 't' })
    rerender({ ...baseProps, isInBulkMode: false })
    fireEvent.keyDown(window, { key: 's' })
    fireEvent.keyDown(window, { key: 'e' })
    expect(callbacks.onOpenBulkFile).toHaveBeenCalledTimes(1)
    expect(callbacks.onOpenBulkTag).toHaveBeenCalledTimes(1)
    expect(callbacks.onOpenBulkSnooze).toHaveBeenCalledTimes(1)
    expect(callbacks.onOpenBulkArchiveDialog).toHaveBeenCalledTimes(1)
  })

  it('keeps one inbox keydown listener across item churn and reads the latest items', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const callbacks = {
      onRefresh: vi.fn(),
      onArchiveFocusedItem: vi.fn(),
      onOpenBulkFile: vi.fn(),
      onOpenBulkTag: vi.fn(),
      onOpenBulkSnooze: vi.fn(),
      onOpenBulkArchiveDialog: vi.fn(),
      onOpenSourceUrl: vi.fn()
    }
    const baseProps = {
      enabled: true,
      isDetailPanelOpen: false,
      isBulkOverlayOpen: false,
      isInBulkMode: false,
      focusedItemId: 'item-1',
      ...callbacks
    }
    const { rerender, unmount } = renderHook((props) => useInboxKeyboard(props), {
      initialProps: { ...baseProps, items: mocks.inbox.items as never }
    })

    const keydownAdds = (): unknown[] => addSpy.mock.calls.filter(([type]) => type === 'keydown')
    const keydownRemoves = (): unknown[] =>
      removeSpy.mock.calls.filter(([type]) => type === 'keydown')

    expect(keydownAdds()).toHaveLength(1)

    // Every refetch/optimistic update hands the hook a fresh array identity.
    for (let i = 0; i < 5; i++) {
      rerender({ ...baseProps, items: [...mocks.inbox.items] as never })
    }

    expect(keydownAdds()).toHaveLength(1)
    expect(keydownRemoves()).toHaveLength(0)

    // The single listener must still see the newest items array.
    rerender({
      ...baseProps,
      items: [
        { id: 'item-1', title: 'First', sourceUrl: 'https://example.com/one' },
        { id: 'item-9', title: 'Ninth', sourceUrl: 'https://example.com/nine' }
      ] as never
    })
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(callbacks.onArchiveFocusedItem).toHaveBeenCalledWith('item-1', 'item-9')

    unmount()
    expect(keydownRemoves()).toHaveLength(1)

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('handles the countdown hook', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-10T12:00:00.000Z'))
    const countdown = renderHook(() =>
      useCountdown(Math.floor(new Date('2026-05-10T12:01:05.000Z').getTime() / 1000))
    )
    expect(countdown.result.current.formattedTime).toBe('1:05')
    act(() => {
      vi.advanceTimersByTime(65_000)
    })
    expect(countdown.result.current.isExpired).toBe(true)
    countdown.unmount()
  })
})

describe('state and settings hooks', () => {
  it('persists expanded tasks and reloads when storage key changes', () => {
    localStorage.setItem('expandedTasks-a', JSON.stringify(['task-1']))
    const { result, rerender } = renderHook(
      ({ keyName }) => useExpandedTasks({ storageKey: keyName }),
      {
        initialProps: { keyName: 'a' }
      }
    )

    expect(result.current.isExpanded('task-1')).toBe(true)
    act(() => result.current.toggleExpanded('task-2'))
    expect(result.current.isExpanded('task-2')).toBe(true)
    act(() => result.current.collapse('task-1'))
    expect(result.current.isExpanded('task-1')).toBe(false)
    act(() =>
      result.current.expandAll([
        { id: 'parent', subtaskIds: ['child'] },
        { id: 'child', subtaskIds: [] }
      ] as never)
    )
    expect(result.current.expandedIds).toEqual(new Set(['parent']))
    act(() => result.current.collapseAll())
    expect(result.current.expandedIds).toEqual(new Set())

    localStorage.setItem('expandedTasks-b', JSON.stringify(['other']))
    rerender({ keyName: 'b' })
    expect(result.current.expandedIds).toEqual(new Set(['other']))
  })

  it('manages storage usage success and failure states', async () => {
    const { result } = renderHook(() => useStorageUsage())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data?.used).toBe(512)

    vi.mocked(syncService.getStorageBreakdown).mockRejectedValueOnce(new Error('quota failed'))
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.error).toBe('quota failed')

    // A Tauri command rejects with a `CommandError` object, not an `Error`.
    vi.mocked(syncService.getStorageBreakdown)
      .mockRejectedValueOnce({ kind: 'network', code: 'offline', message: 'server unreachable' })
      .mockRejectedValueOnce(undefined)
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.error).toBe('server unreachable')
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.error).toBe('generic.somethingWentWrong')
  })

  it('loads, updates, and receives journal and keyboard settings', async () => {
    vi.spyOn(settings.settingsService, 'getJournalSettings').mockResolvedValueOnce({
      defaultTemplate: null,
      weekdayTemplates: {},
      showSchedule: true,
      showTasks: true,
      showAIConnections: true,
      showStatsFooter: false,
      showOnThisDay: true,
      allYearsView: false
    })
    const save = vi.spyOn(settings.settingsService, 'setJournalSettings').mockResolvedValueOnce({
      success: true
    })
    const listen = vi.spyOn(settings, 'onSettingsChanged').mockReturnValueOnce(mocks.unsubscribe)

    const journal = renderHook(() => useJournalSettings())
    await waitFor(() => expect(journal.result.current.isLoading).toBe(false))
    await act(async () => {
      await journal.result.current.setDefaultTemplate('daily')
    })
    expect(save).toHaveBeenCalledWith({
      defaultTemplate: 'daily'
    })
    const [settingsChanged] = listen.mock.calls[0]
    act(() => {
      settingsChanged({ key: 'journal', value: { showStatsFooter: true } })
    })
    expect(journal.result.current.settings.showStatsFooter).toBe(true)

    const keyboard = renderHook(() => useKeyboardSettings())
    await waitFor(() => expect(keyboard.result.current.isLoading).toBe(false))
    expect(keyboard.result.current.settings.globalCapture).toEqual({
      key: 'Space',
      modifiers: { meta: true, shift: true }
    })
    await act(async () => {
      await keyboard.result.current.updateSettings({
        globalCapture: { key: 'K', modifiers: { meta: true } }
      })
      await keyboard.result.current.resetToDefaults()
    })
    expect(settings.settingsService.setKeyboardSettings).toHaveBeenCalledWith({
      globalCapture: { key: 'K', modifiers: { meta: true } }
    })
    expect(settings.settingsService.resetKeyboardSettings).toHaveBeenCalled()
  })

  it('loads and updates editor and calendar preferences', async () => {
    let settingsChanged: ((event: { key: string; value: unknown }) => void) | null = null
    vi.spyOn(settings, 'onSettingsChanged').mockImplementation((callback) => {
      settingsChanged = callback
      return mocks.unsubscribe
    })

    const editor = renderHook(() => useEditorSettings())
    await waitFor(() => expect(editor.result.current.isLoading).toBe(false))
    expect(editor.result.current.settings.width).toBe('full')
    await act(async () => {
      await editor.result.current.updateSettings({ width: 'normal' })
    })
    expect(settings.settingsService.setEditorSettings).toHaveBeenCalledWith({ width: 'normal' })
    act(() => settingsChanged?.({ key: 'editor', value: { toolbarMode: 'floating' } }))
    expect(editor.result.current.settings.toolbarMode).toBe('floating')

    vi.mocked(settings.settingsService.setEditorSettings).mockResolvedValueOnce({
      success: false,
      error: 'editor failed'
    })
    await act(async () => {
      await editor.result.current.updateSettings({ width: 'full' })
    })
    expect(editor.result.current.error).toBe('editor failed')

    const calendar = renderHook(() => useCalendarPreferences())
    await waitFor(() => expect(calendar.result.current.isLoading).toBe(false))
    expect(calendar.result.current.settings).toMatchObject({
      defaultView: 'week',
      dayCellClickBehavior: 'journal'
    })
    await act(async () => {
      await calendar.result.current.updateSettings({ dayCellClickBehavior: 'calendar' })
    })
    expect(settings.settingsService.setCalendarSettings).toHaveBeenCalledWith({
      dayCellClickBehavior: 'calendar'
    })
    act(() =>
      settingsChanged?.({ key: 'calendar', value: { calendarPageClickOverride: 'journal' } })
    )
    expect(calendar.result.current.settings.calendarPageClickOverride).toBe('journal')
    expect(resolveDayCellClickBehavior(calendar.result.current.settings, true)).toBe('journal')
    expect(
      resolveDayCellClickBehavior(
        { ...calendar.result.current.settings, calendarPageClickOverride: 'inherit' },
        true
      )
    ).toBe('calendar')
  })

  it('covers graph filters, queries, settings, day context, and undo actions', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = queryWrapper(queryClient)

    const filters = renderHook(() => useGraphFilters(GRAPH_VIEW_STATE_DEFAULTS))
    expect(filters.result.current.isFiltered).toBe(false)
    act(() => filters.result.current.dispatch({ type: 'TOGGLE_ENTITY_TYPE', entityType: 'note' }))
    expect(filters.result.current.filterState.showNotes).toBe(false)
    act(() => filters.result.current.dispatch({ type: 'TOGGLE_ORPHANS' }))
    act(() => filters.result.current.dispatch({ type: 'TOGGLE_CANVAS_EDGES' }))
    expect(filters.result.current.filterState.showCanvasEdges).toBe(false)
    act(() => filters.result.current.dispatch({ type: 'SET_SELECTED_TAGS', tags: ['work'] }))
    act(() =>
      filters.result.current.dispatch({ type: 'SET_FOCUS_NODE', nodeId: 'note-1', depth: 3 })
    )
    act(() => filters.result.current.dispatch({ type: 'SET_FOCUS_DEPTH', depth: 4 }))
    act(() => filters.result.current.dispatch({ type: 'SET_SEARCH_QUERY', query: 'alpha' }))
    expect(filters.result.current.isFiltered).toBe(true)
    act(() => filters.result.current.dispatch({ type: 'CLEAR_FOCUS' }))
    act(() => filters.result.current.dispatch({ type: 'RESET_FILTERS' }))
    expect(filters.result.current.isFiltered).toBe(false)

    const graph = renderHook(() => useGraphData(), { wrapper })
    await waitFor(() => expect(graph.result.current.data?.nodes).toEqual([{ id: 'note-1' }]))
    const local = renderHook(({ noteId }) => useLocalGraphData(noteId), {
      initialProps: { noteId: undefined as string | undefined },
      wrapper
    })
    expect(graphService.getLocal).not.toHaveBeenCalled()
    local.rerender({ noteId: 'note-1' })
    await waitFor(() => expect(local.result.current.data?.nodes).toEqual([{ id: 'local-1' }]))

    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    renderHook(() => useGraphReactivity(), { wrapper })
    act(() => {
      mocks.notesListeners.created()
      mocks.taskListeners.updated()
    })
    // The graph refetch is debounced so one save cannot fan out into several.
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['graph'] })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['graph'] }))
    // Canvas arrows are graph edges, so a canvas save refreshes the graph too.
    invalidate.mockClear()
    act(() => mocks.canvasListeners.updated())
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['graph'] }))

    const graphSettings = renderHook(() => useGraphSettings(), { wrapper })
    await waitFor(() => expect(graphSettings.result.current.settings.layout).toBe('circular'))
    act(() => graphSettings.result.current.updateSettings({ animateLayout: false }))
    await waitFor(() =>
      expect(queryClient.getQueryData(['settings', 'graph'])).toMatchObject({
        animateLayout: false
      })
    )

    const dayContext = renderHook(() => useDayContext('2026-05-10'), { wrapper })
    await waitFor(() => expect(dayContext.result.current.tasks).toHaveLength(1))
    act(() =>
      mocks.taskListeners.updated({
        task: { dueDate: '2026-05-10' },
        changes: {}
      })
    )
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['journal', 'dayContext', '2026-05-10']
    })
    await act(async () => {
      await dayContext.result.current.reload()
    })

    const undo = renderHook(() => useUndoableAction(), { wrapper })
    await act(async () => {
      await undo.result.current.archiveWithUndo('item-1', 'First')
      await undo.result.current.fileWithUndo('item-2', 'Second')
    })
    expect(mocks.inbox.archive).toHaveBeenCalledWith('item-1')
    const firstToast = vi.mocked(toast.success).mock.calls[0]?.[1] as {
      action?: { onClick: () => void }
    }
    await act(async () => {
      firstToast.action?.onClick()
    })
    expect(mocks.inbox.undoArchive).toHaveBeenCalledWith('item-1')
  })
})

describe('DOM and cache hooks', () => {
  it('traps and restores focus inside a container', () => {
    function Trap({ active }: { active: boolean }) {
      const ref = useFocusTrap({ isActive: active })
      return (
        <div ref={ref}>
          <button>first</button>
          <button>last</button>
        </div>
      )
    }

    render(<button>outside</button>)
    screen.getByText('outside').focus()
    const { rerender } = render(<Trap active />)
    expect(screen.getByText('first')).toHaveFocus()

    screen.getByText('last').focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(screen.getByText('first')).toHaveFocus()

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(screen.getByText('last')).toHaveFocus()

    rerender(<Trap active={false} />)
    expect(screen.getByText('outside')).toHaveFocus()
  })

  it('subscribes folder-view events and invalidates all folder caches', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const { unmount } = renderHook(() => useFolderViewEvents(), {
      wrapper: queryWrapper(queryClient)
    })

    act(() => mocks.notesListeners.created())
    expect(invalidate).toHaveBeenCalled()
    unmount()
    expect(mocks.unsubscribe).toHaveBeenCalled()
  })
})

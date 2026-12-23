import * as settings from '@/services/settings-service'
import { renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  SIDEBAR_NOTES_FIRST_SETTINGS_KEY,
  SIDEBAR_SHOW_FILES_SETTINGS_KEY,
  useSidebarTreeViewOptions
} from './use-sidebar-tree-view-options'

afterEach(() => vi.restoreAllMocks())

type SettingsListener = (event: { key: string; value: unknown }) => void

function mockSettings(
  values: Pick<typeof settings.settingsService, 'getSidebarNotesFirst' | 'getSidebarShowFiles'> &
    Partial<Pick<typeof settings.settingsService, 'setSidebarNotesFirst' | 'setSidebarShowFiles'>>,
  listen: typeof settings.onSettingsChanged = () => () => {}
) {
  const service = settings.settingsService
  vi.spyOn(service, 'getSidebarNotesFirst').mockImplementation(values.getSidebarNotesFirst)
  vi.spyOn(service, 'getSidebarShowFiles').mockImplementation(values.getSidebarShowFiles)
  if (values.setSidebarNotesFirst)
    vi.spyOn(service, 'setSidebarNotesFirst').mockImplementation(values.setSidebarNotesFirst)
  if (values.setSidebarShowFiles)
    vi.spyOn(service, 'setSidebarShowFiles').mockImplementation(values.setSidebarShowFiles)
  vi.spyOn(settings, 'onSettingsChanged').mockImplementation(listen)
}

describe('useSidebarTreeViewOptions', () => {
  // Every host without the channel, and every install without a stored row,
  // gets the tree it always had.
  it('defaults to folders first and files shown on a host with no settings channel', async () => {
    const missing = new Error('no settings channel')
    vi.spyOn(settings.settingsService, 'getSidebarNotesFirst').mockRejectedValue(missing)
    vi.spyOn(settings.settingsService, 'getSidebarShowFiles').mockRejectedValue(missing)
    vi.spyOn(settings, 'onSettingsChanged').mockImplementation(() => {
      throw missing
    })

    const { result, unmount } = renderHook(() => useSidebarTreeViewOptions())

    await waitFor(() => expect(result.current.notesFirst).toBe(false))
    expect(result.current.showFiles).toBe(true)
    expect(result.current.error).toBeNull()
    expect(() => unmount()).not.toThrow()
  })

  it('loads both stored flags', async () => {
    mockSettings({
      getSidebarNotesFirst: vi.fn(() => Promise.resolve(true)),
      getSidebarShowFiles: vi.fn(() => Promise.resolve(false))
    })

    const { result } = renderHook(() => useSidebarTreeViewOptions())

    await waitFor(() => expect(result.current.notesFirst).toBe(true))
    expect(result.current.showFiles).toBe(false)
  })

  it('keeps the defaults when the stored flags cannot be read', async () => {
    const getSidebarNotesFirst = vi.fn(() => Promise.reject(new Error('db closed')))
    mockSettings({
      getSidebarNotesFirst,
      getSidebarShowFiles: vi.fn(() => Promise.reject(new Error('db closed')))
    })

    const { result } = renderHook(() => useSidebarTreeViewOptions())

    await waitFor(() => expect(getSidebarNotesFirst).toHaveBeenCalled())
    expect(result.current.notesFirst).toBe(false)
    expect(result.current.showFiles).toBe(true)
  })

  it('keeps the defaults when subscribing to changes throws', async () => {
    const getSidebarNotesFirst = vi.fn(() => Promise.resolve(true))
    mockSettings(
      { getSidebarNotesFirst, getSidebarShowFiles: vi.fn(() => Promise.resolve(false)) },
      () => {
        throw new Error('no settings channel')
      }
    )

    const { result, unmount } = renderHook(() => useSidebarTreeViewOptions())

    // The stored values still load; only live updates are lost.
    await waitFor(() => expect(result.current.notesFirst).toBe(true))
    expect(result.current.showFiles).toBe(false)
    expect(() => unmount()).not.toThrow()
  })

  // A change synced in or made in another window. `false` must land too.
  it('follows settings changes for its own keys only, false included', async () => {
    // Each flag receives the same broadcast.
    const listeners: SettingsListener[] = []
    const listener: SettingsListener = (event) => listeners.forEach((l) => l(event))
    mockSettings(
      {
        getSidebarNotesFirst: vi.fn(() => Promise.resolve(false)),
        getSidebarShowFiles: vi.fn(() => Promise.resolve(true))
      },
      (next) => {
        listeners.push(next)
        return () => {}
      }
    )

    const { result } = renderHook(() => useSidebarTreeViewOptions())
    await waitFor(() => expect(settings.onSettingsChanged).toHaveBeenCalled())

    act(() => listener({ key: SIDEBAR_NOTES_FIRST_SETTINGS_KEY, value: true }))
    act(() => listener({ key: SIDEBAR_SHOW_FILES_SETTINGS_KEY, value: false }))
    expect(result.current.notesFirst).toBe(true)
    expect(result.current.showFiles).toBe(false)

    act(() => listener({ key: 'sidebar.navCollapsed', value: false }))
    act(() => listener({ key: SIDEBAR_NOTES_FIRST_SETTINGS_KEY, value: 'yes' }))
    expect(result.current.notesFirst).toBe(true)

    act(() => listener({ key: SIDEBAR_NOTES_FIRST_SETTINGS_KEY, value: false }))
    expect(result.current.notesFirst).toBe(false)
  })

  it('writes optimistically through the matching setter', async () => {
    const setSidebarNotesFirst = vi.fn(() => Promise.resolve({ success: true }))
    const setSidebarShowFiles = vi.fn(() => Promise.resolve({ success: true }))
    mockSettings({
      getSidebarNotesFirst: vi.fn(() => Promise.resolve(false)),
      getSidebarShowFiles: vi.fn(() => Promise.resolve(true)),
      setSidebarNotesFirst,
      setSidebarShowFiles
    })

    const { result } = renderHook(() => useSidebarTreeViewOptions())
    await waitFor(() => expect(settings.settingsService.getSidebarShowFiles).toHaveBeenCalled())

    act(() => result.current.setNotesFirst(true))
    expect(result.current.notesFirst).toBe(true)
    act(() => result.current.setShowFiles(false))
    expect(result.current.showFiles).toBe(false)

    await waitFor(() => expect(setSidebarShowFiles).toHaveBeenCalledWith(false))
    expect(setSidebarNotesFirst).toHaveBeenCalledWith(true)
    expect(result.current.error).toBeNull()
  })

  it('rolls back and surfaces the message when a write fails', async () => {
    mockSettings({
      getSidebarNotesFirst: vi.fn(() => Promise.resolve(false)),
      getSidebarShowFiles: vi.fn(() => Promise.resolve(true)),
      setSidebarNotesFirst: vi.fn(() => Promise.reject(new Error('disk is read-only'))),
      setSidebarShowFiles: vi.fn(() => Promise.resolve({ success: false, error: 'locked' }))
    })

    const { result } = renderHook(() => useSidebarTreeViewOptions())
    await waitFor(() => expect(settings.settingsService.getSidebarShowFiles).toHaveBeenCalled())

    await act(async () => {
      result.current.setNotesFirst(true)
    })
    await waitFor(() => expect(result.current.notesFirst).toBe(false))
    expect(result.current.error).toBe('disk is read-only')

    await act(async () => {
      result.current.setShowFiles(false)
    })
    await waitFor(() => expect(result.current.showFiles).toBe(true))
  })
})

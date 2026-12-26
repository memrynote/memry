import * as settings from '@/services/settings-service'
import { commands, events } from '../../../generated/bindings'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useFeatureFlags } from './use-feature-flags'

describe('useFeatureFlags', () => {
  let settingsChangedListener: ((event: { key: string; value: unknown }) => void) | null

  beforeEach(() => {
    settingsChangedListener = null

    vi.mocked(commands.settingsGetGroup).mockResolvedValue({
      home: true,
      inbox: false,
      journal: true,
      tasks: true,
      calendar: true,
      graph: true
    })
    vi.spyOn(settings.settingsService, 'setFeaturesSettings').mockResolvedValue({ success: true })
    vi.spyOn(settings, 'onSettingsChanged').mockImplementation(
      (cb: (event: { key: string; value: unknown }) => void) => {
        settingsChangedListener = cb
        return () => {
          settingsChangedListener = null
        }
      }
    )
  })

  it('loads persisted flags', async () => {
    const { result } = renderHook(() => useFeatureFlags())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isEnabled('inbox')).toBe(false)
    expect(result.current.isEnabled('tasks')).toBe(true)
  })

  it('restores the open vault’s disabled modules after Keychain recovery without remounting', async () => {
    const status = {
      isOpen: true,
      path: '/notes',
      isIndexing: false,
      indexProgress: 0,
      error: null
    }
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({ ...status, revision: 1 })
    vi.mocked(commands.settingsGetGroup).mockRejectedValue(new Error('Keychain locked'))
    const { result } = renderHook(() => useFeatureFlags())
    await waitFor(() => expect(result.current.error).toBe('Keychain locked'))

    vi.mocked(commands.settingsGetGroup).mockResolvedValue({ tasks: false, calendar: false })
    await act(async () => {
      for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
        notify({ event: 'vault-status-changed-event', id: 1, payload: { ...status, revision: 2 } })
      }
    })
    expect(result.current.isEnabled('tasks')).toBe(false)
    expect(result.current.isEnabled('calendar')).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('setFlag persists and updates optimistically', async () => {
    const { result } = renderHook(() => useFeatureFlags())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    await act(async () => {
      await result.current.setFlag('tasks', false)
    })
    expect(settings.settingsService.setFeaturesSettings).toHaveBeenCalledWith({ tasks: false })
    expect(result.current.isEnabled('tasks')).toBe(false)
  })

  it('reacts to external settings:changed events', async () => {
    const { result } = renderHook(() => useFeatureFlags())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    act(() => settingsChangedListener?.({ key: 'features', value: { graph: false } }))
    expect(result.current.isEnabled('graph')).toBe(false)
  })

  it('settings:changed during the initial fetch wins over the stale fetch result', async () => {
    let resolveGet!: (value: Record<string, boolean>) => void
    vi.mocked(commands.settingsGetGroup).mockReturnValue(
      new Promise((resolve) => {
        resolveGet = resolve
      })
    )

    const { result } = renderHook(() => useFeatureFlags())
    act(() => settingsChangedListener?.({ key: 'features', value: { graph: false } }))
    await act(async () => {
      // stale snapshot read before the write: still has graph: true
      resolveGet({
        home: true,
        inbox: false,
        journal: true,
        tasks: true,
        calendar: true,
        graph: true
      })
    })

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isEnabled('graph')).toBe(false)
  })

  it('setFlag during the initial fetch wins over the stale fetch result', async () => {
    let resolveGet!: (value: Record<string, boolean>) => void
    vi.mocked(commands.settingsGetGroup).mockReturnValue(
      new Promise((resolve) => {
        resolveGet = resolve
      })
    )

    const { result } = renderHook(() => useFeatureFlags())
    await act(async () => {
      await result.current.setFlag('tasks', false)
    })
    await act(async () => {
      resolveGet({
        home: true,
        inbox: false,
        journal: true,
        tasks: true,
        calendar: true,
        graph: true
      })
    })

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isEnabled('tasks')).toBe(false)
  })
})

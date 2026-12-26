import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GENERAL_SETTINGS_DEFAULTS } from '@memry/contracts/settings-schemas'
import { commands, events, type Value } from '../../../generated/bindings'
import { useGeneralSettings } from './use-general-settings'
import { useAppearanceSync } from './use-theme-sync'

let revision = 0
const status = (path: string) => ({
  isOpen: true,
  path,
  isIndexing: false,
  indexProgress: 0,
  error: null,
  revision: ++revision
})

async function publishOpen(path: string) {
  const payload = status(path)
  await act(async () => {
    for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
      notify({ event: 'vault-status-changed-event', id: 1, payload })
    }
  })
}

describe('general settings after a locked restart', () => {
  beforeEach(() => {
    vi.mocked(commands.vaultGetStatus).mockResolvedValue(status('/a'))
    vi.mocked(commands.settingsGetGroup).mockRejectedValue(new Error('Keychain locked'))
  })

  it('applies the saved theme and Reduce Motion to the mounted window on unlock', async () => {
    const { result } = renderHook(useAppearanceSync)
    await waitFor(() => expect(result.current.error).toBe('Keychain locked'))
    vi.mocked(commands.settingsGetGroup).mockResolvedValue({
      ...GENERAL_SETTINGS_DEFAULTS,
      theme: 'dark',
      reduceMotion: 'on'
    })
    await publishOpen('/a')
    expect(result.current.settings.theme).toBe('dark')
    expect(document.documentElement).toHaveAttribute('data-reduce-motion', 'on')
    expect(result.current.error).toBeNull()
  })

  it('ignores a delayed recovery read after switching vaults', async () => {
    const { result } = renderHook(useGeneralSettings)
    await waitFor(() => expect(result.current.error).toBe('Keychain locked'))
    const first = Promise.withResolvers<Value>()
    vi.mocked(commands.settingsGetGroup)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ theme: 'light', reduceMotion: 'system' })
    await publishOpen('/a')
    await publishOpen('/b')
    await act(async () => first.resolve({ theme: 'dark', reduceMotion: 'on' }))
    expect(result.current.settings).toMatchObject({ theme: 'light', reduceMotion: 'system' })
  })

  it('keeps local and external changes newer than the recovery snapshot', async () => {
    const { result } = renderHook(useGeneralSettings)
    await waitFor(() => expect(result.current.error).toBe('Keychain locked'))
    const read = Promise.withResolvers<Value>()
    vi.mocked(commands.settingsGetGroup)
      .mockReturnValueOnce(read.promise)
      .mockResolvedValue({ reduceMotion: 'on' })
    await publishOpen('/a')
    await act(async () => {
      await result.current.updateSettings({ theme: 'dark' })
      for (const [notify] of vi.mocked(events.settingsChangedEvent.listen).mock.calls) {
        notify({
          event: 'settings-changed-event',
          id: 1,
          payload: { key: 'general', fields: ['reduceMotion'] }
        })
      }
    })
    await act(async () => read.resolve({ theme: 'white', reduceMotion: 'system', fontSizePx: 21 }))
    expect(result.current.settings).toMatchObject({
      theme: 'dark',
      reduceMotion: 'on',
      fontSizePx: 21
    })
  })
})
